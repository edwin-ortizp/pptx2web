#!/usr/bin/env node
// team — CLI determinista del equipo de skills (sin dependencias).
// Uso: node .claude/team.mjs <comando> [args]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = '0.13.0';
const FOLDERS = ['to-do', 'in-progress', 'done', 'archived'];
const STATES = {
  'Borrador': 'to-do', 'Aprobado': 'to-do',
  'En desarrollo': 'in-progress', 'En verificación': 'in-progress',
  'Cerrado': 'done', 'Descartado': 'archived', 'Archivado': 'archived',
};
const LEVELS = ['XS', 'S', 'M', 'L'];
const REQUIRED = { XS: [0, 7, 8, 9], S: [0, 1, 7, 8, 9], M: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], L: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] };
const LABELS = ['En palabras simples', 'Resumen', 'Producto', 'UX/UI', 'Diseño técnico', 'Pruebas', 'Documentación', 'Tareas', 'Bitácora', 'Historial'];

const ROOT = findRoot(process.cwd());
const DOCS = path.join(ROOT, 'docs');
const BK = path.join(DOCS, 'backlog');
const SELF = fileURLToPath(import.meta.url);

function findRoot(start) {
  let c = start;
  for (;;) {
    if (fs.existsSync(path.join(c, '.git')) || fs.existsSync(path.join(c, 'docs', 'backlog'))) return c;
    const p = path.dirname(c);
    if (p === c) return start;
    c = p;
  }
}
const pad = n => String(n).padStart(2, '0');
function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
process.stdout.on('error', e => { if (e.code === 'EPIPE') process.exit(0); });
const out = s => process.stdout.write(s + '\n');
function fail(msg) { process.stderr.write('✖ ' + msg + '\n'); process.exit(1); }
const rel = p => path.relative(ROOT, p).split(path.sep).join('/');

// ---------- identificadores de cambio (CHG-059) ----------
// Nuevos: CHG-AAAA-MM-DD-CLAVE-xx. Fecha de creación, clave del módulo y la función en MAYÚSCULAS
// (MEALS-CREATE-BUTTON) y 2 caracteres base32 Crockford al azar. Sin numeración compartida: dos ramas
// creadas desde el mismo main no obtienen el mismo ID, ni siquiera con la misma clave el mismo día.
// La carpeta se llama igual que el ID. Legados: CHG-NNN-slug. Se leen siempre; los abiertos se
// convierten con «team migrate» y conservan el anterior como alias.
const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';
const NEW_ID_SRC = '\\d{4}-\\d{2}-\\d{2}-(?:[A-Z0-9]+-)+[0-9a-hjkmnp-tv-z]{2}';
const CHG_NAME_RE = new RegExp(`^(CHG-(?:(\\d{4}-\\d{2}-\\d{2})-((?:[A-Z0-9]+-)*[A-Z0-9]+)-([0-9a-hjkmnp-tv-z]{2})$|(\\d+)(?=-|$)))`);
const CHG_ID_TEXT = `CHG-(?:${NEW_ID_SRC}(?![0-9A-Za-z])|\\d+)`;
const CHG_KEY_RE = new RegExp(`^(CHG-(?:${NEW_ID_SRC}|\\d+))#(\\d+)$`);
const FULL_ID_RE = new RegExp(`^${CHG_ID_TEXT}$`);
const KEY_RE = /^[A-Z0-9]+(?:-[A-Z0-9]+){0,5}$/;
const STOPWORDS = new Set(['DE', 'LA', 'EL', 'Y', 'E', 'O', 'EN', 'PARA', 'CON', 'POR', 'UN', 'UNA', 'LOS', 'LAS', 'DEL', 'AL', 'A', 'SE', 'SU', 'SUS', 'QUE', 'THE', 'OF', 'AND', 'TO', 'IN', 'FOR']);
// Referencia de cambio: ID completo o legado, número, clave (con o sin sufijo) o sufijo.
const isChangeRef = a => typeof a === 'string' && (CHG_NAME_RE.test(a) || /^(?:CHG-)?\d{1,5}$/i.test(a) || /^(?:CHG-)?[0-9a-z]+(?:-[0-9a-z]+)*$/i.test(a));
const isLegacyName = name => !!(CHG_NAME_RE.exec(name) || [])[5];
const isValidKey = k => KEY_RE.test(k) && k.length <= 40;
function idDate(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function base32(bytes, n) { return [...bytes].slice(0, n).map(b => CROCKFORD[b % 32]).join(''); }
// Clave a partir de un título o slug: sin tildes, en mayúsculas, sin palabras vacías, hasta 4 palabras.
function keyFromTitle(s) {
  const words = String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const useful = words.filter(w => !STOPWORDS.has(w));
  let key = (useful.length ? useful : words).slice(0, 4).join('-') || 'CAMBIO';
  while (key.length > 40 && key.includes('-')) key = key.slice(0, key.lastIndexOf('-'));
  return key.slice(0, 40);
}
// IDs ya usados en cualquier rama conocida (locales y remotas). Es una comprobación extra: el azar ya hace improbable el choque.
function knownIdsInRefs() {
  if (!isGit()) return [];
  try {
    const refs = execSync('git for-each-ref --format=%(refname) refs/heads refs/remotes', { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' }).split('\n').filter(Boolean).slice(0, 100);
    const ids = new Set();
    for (const ref of refs) {
      const r = spawnSync('git', ['ls-tree', '-r', '-d', '--name-only', ref, '--', 'docs/backlog'], { cwd: ROOT, encoding: 'utf8' });
      for (const line of (r.stdout || '').split('\n')) { const m = CHG_NAME_RE.exec(line.split('/').pop() || ''); if (m) ids.add(m[1]); }
    }
    return [...ids];
  } catch { return []; }
}
function newChangeId(key, existing = listChanges()) {
  const taken = new Set([...existing.map(c => c.id), ...existing.map(c => c.legacyId).filter(Boolean), ...knownIdsInRefs()]);
  const date = idDate();
  for (let i = 0; i < 200; i++) {
    const id = `CHG-${date}-${key}-${base32(crypto.randomBytes(2), 2)}`;
    if (!taken.has(id)) return id;
  }
  fail(`No quedan IDs libres para la clave ${key} hoy; usa otra con --key.`);
}
// ID determinista para migrar un cambio legado: igual en cualquier rama que lo migre. La clave sale
// del título (el slug de la carpeta suele venir recortado) y el sufijo, del nombre de la carpeta.
function migratedId(folderName, created, title = '') {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(created || '');
  const date = m ? `${m[1]}-${m[2]}-${m[3]}` : '0000-00-00';
  const key = keyFromTitle(title || folderName.replace(/^CHG-\d+-?/i, '').split('#')[0]);
  return `CHG-${date}-${key}-${base32(crypto.createHash('sha256').update(folderName).digest(), 2)}`;
}

// ---------- lectura de cambios ----------
function listChanges() {
  const res = [];
  for (const folder of FOLDERS) {
    const dir = path.join(BK, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const m = CHG_NAME_RE.exec(name);
      const file = path.join(dir, name, 'CHANGE.md');
      if (!m || !fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      const legacy = !!m[5];
      res.push({ num: legacy ? +m[5] : null, key: legacy ? null : m[3], legacy, id: m[1], name, folder, dir: path.join(dir, name), file, text, ...parse(text) });
    }
  }
  return res.sort(compareChanges);
}
// Legados por número; después los nuevos por fecha y hora de creación (y el ID para desempatar).
function compareChanges(a, b) {
  if (a.legacy !== b.legacy) return a.legacy ? -1 : 1;
  if (a.legacy) return a.num - b.num || a.name.localeCompare(b.name);
  return a.id.slice(4, 14).localeCompare(b.id.slice(4, 14)) || a.created.localeCompare(b.created) || a.id.localeCompare(b.id);
}
function parse(text) {
  const title = (/^# CHG-\S+\s*·\s*(.+)$/m.exec(text) || [])[1]?.trim() || '';
  const state = (/^\*\*Estado:\*\*\s*(.+?)\s*$/m.exec(text) || [])[1] || '';
  const level = (/^\*\*Nivel:\*\*\s*(XS|S|M|L)\b/m.exec(text) || [])[1] || 'M';
  const model = (/^\*\*Modelo sugerido:\*\*\s*(.+?)\s*$/m.exec(text) || [])[1] || '';
  const legacyId = (/^\*\*ID anterior:\*\*\s*(CHG-\d+)\b/m.exec(text) || [])[1] || null;
  const author = (/^\*\*Autor:\*\*\s*(.+?)\s*$/m.exec(text) || [])[1]?.replace(/^—$/, '') || '';
  const created = (/^\*\*Creado:\*\*\s*([^·\n]*?)\s*(?:·|$)/m.exec(text) || [])[1] || '';
  const depLine = (/^\*\*Depende de:\*\*\s*(.*?)\s*$/m.exec(text) || [])[1] || '';
  const dependsOn = depLine.split(/[,;\s]+/).map(s => s.replace(/[`*]/g, '')).filter(s => FULL_ID_RE.test(s));
  const tasks = [...text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/^- \[( |x|X)\] (.*)$/gm)];
  const done = tasks.filter(t => t[1] !== ' ').length;
  return { title, state, level, model, legacyId, author, created, dependsOn, tasks, done, total: tasks.length };
}
// Resuelve una referencia: ID completo, número legado (58 o CHG-058), alias «ID anterior», clave
// con o sin sufijo (meals-create-button, MEALS-CREATE-BUTTON-k7) o sufijo único (k7). Sin distinguir mayúsculas.
function resolveChange(ref, list = listChanges()) {
  const s = String(ref ?? '').trim();
  if (!s) return { error: 'Falta el ID del cambio (ej. CHG-2026-12-14-MEALS-CREATE-BUTTON-k7, su clave meals-create-button, o un legado como 58).' };
  const low = s.toLowerCase();
  const one = hits => hits.length === 1 ? { change: hits[0] } : hits.length > 1 ? { error: `«${s}» es ambiguo: ${hits.map(c => c.id + (c.legacyId ? ` (antes ${c.legacyId})` : '')).join(', ')}. Usa el ID completo.` } : null;
  const exact = one(list.filter(c => c.id.toLowerCase() === low));
  if (exact) return exact;
  const num = /^(?:chg-?)?(\d{1,5})$/.exec(low);
  if (num) {
    const n = +num[1];
    const r = one(list.filter(c => (c.legacy && c.num === n) || (c.legacyId && +c.legacyId.slice(4) === n)));
    if (r) return r;
  }
  if (/^[0-9a-z-]{2,}$/.test(low)) {
    const bare = low.replace(/^chg-/, '');
    const fresh = list.filter(c => !c.legacy);
    const tail = c => c.id.slice(15).toLowerCase(); // CLAVE-xx
    const r = one(fresh.filter(c => tail(c) === bare || c.key.toLowerCase() === bare || c.id.slice(4).toLowerCase() === bare))
      || one(fresh.filter(c => c.key.toLowerCase().startsWith(bare)))
      || (/^[0-9a-z]{2}$/.test(bare) ? one(fresh.filter(c => c.id.slice(-2) === bare)) : null);
    if (r) return r;
  }
  return { error: `No existe ${num ? `CHG-${num[1].padStart(3, '0')}` : s} en docs/backlog/.` };
}
function find(idArg) {
  const r = resolveChange(idArg);
  if (r.error) fail(r.error);
  return r.change;
}
// Clave estable de un cambio para lo que se guardó con el ID anterior (lecciones de §9).
const stableId = c => c.legacyId || c.id;

// ---------- escritura ----------
function setState(text, state) { return text.replace(/^\*\*Estado:\*\*.*$/m, `**Estado:** ${state}`); }
function setDate(text, label, value) {
  return text.replace(new RegExp(`(\\*\\*${label}:\\*\\*)\\s*[^·\\n]*`), `$1 ${value} `).replace(/ +\n/g, '\n');
}
// CHG-2026-12-14-EVENTOS-EJECUCION-ROLES-07: el historial lleva hora UTC (AAAA-MM-DDTHH:MMZ); las líneas antiguas, solo fecha.
const HISTORY_STAMP = '\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?Z)?';
const HISTORY_LINE = new RegExp(`^- ${HISTORY_STAMP} — `);
const HISTORY_ENTRY = new RegExp(`^${HISTORY_STAMP} — `);
const historyStamp = () => new Date().toISOString().slice(0, 16) + 'Z';
// Quién decide en las compuertas: el alias (o nombre) del perfil; sin perfil, «el usuario». Nunca falla.
function actorName() {
  try {
    const p = fs.existsSync(PROFILE) ? JSON.parse(fs.readFileSync(PROFILE, 'utf8')) : null;
    const v = String(p?.alias || p?.nombre || '').trim();
    return v && !isPlaceholder(v) ? v : 'el usuario';
  } catch { return 'el usuario'; }
}
// Hash por sección del CHANGE.md y el rol de su encabezado (`### 3.1 Experiencia (ux-designer)`); sin rol, `team`.
// §8 y §9 los escribe el CLI y no se atribuyen. Misma lógica en team-beat.mjs: una prueba exige que coincidan.
function sectionHashes(text) {
  const out = {};
  let id = null, role = null, body = [];
  const flush = () => { if (id && !/^[89](\.|$)/.test(id) && !out[id]) out[id] = { role, hash: crypto.createHash('sha256').update(body.join('\n').trim()).digest('hex') }; };
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const h = /^#{2,3}\s+(\d+(?:\.\d+)?)\.?\s/.exec(line);
    if (h) { flush(); id = h[1]; role = (/\(([a-z][a-z0-9-]{0,39})\)\s*$/.exec(line.trim()) || [])[1] || 'team'; body = []; continue; }
    if (/^#{1,2}\s/.test(line)) { flush(); id = null; body = []; continue; }
    if (id) body.push(line.trimEnd());
  }
  flush();
  return out;
}
// Línea base local que el hook del arnés compara al editar el CHANGE.md (CHG-2026-12-14-EVENTOS-EJECUCION-ROLES-07).
function writeSectionBaseline(id, text) {
  try {
    const folder = path.join(ROOT, '.agent-team', 'sections');
    fs.mkdirSync(folder, { recursive: true });
    const ignore = path.join(ROOT, '.agent-team', '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    const file = path.join(folder, `${id}.json`), tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, change: id, at: new Date().toISOString(), sections: sectionHashes(text) }));
    fs.renameSync(tmp, file);
  } catch { /* la línea base es opcional: el hook usa HEAD de git */ }
}
function addHistory(text, msg) {
  const actor = process.env.TEAM_ACTOR === 'panel' ? ' (desde el panel)' : '';
  return text.replace(/\s*$/, '') + `\n- ${historyStamp()} — ${msg}${actor}\n`;
}
function isGit() {
  try { execSync('git rev-parse --is-inside-work-tree', { cwd: ROOT, stdio: 'pipe' }); return true; } catch { return false; }
}
function moveTo(c, folder) {
  if (c.folder === folder) return c.dir;
  const destDir = path.join(BK, folder);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, c.name);
  if (fs.existsSync(dest)) fail(`Ya existe ${rel(dest)}.`);
  let moved = false;
  if (isGit()) {
    try { execSync(`git mv "${c.dir}" "${dest}"`, { cwd: ROOT, stdio: 'pipe' }); moved = true; } catch { /* no versionado aún */ }
  }
  if (!moved) fs.renameSync(c.dir, dest);
  return dest;
}
function save(c, text, folder) {
  const dir = folder ? moveTo(c, folder) : c.dir;
  fs.writeFileSync(path.join(dir, 'CHANGE.md'), text);
  return dir;
}

// ---------- validación ----------
function sectionBody(text, n) {
  const m = new RegExp(`^## ${n}\\.`, 'm').exec(text);
  if (!m) return null;
  const rest = text.slice(text.indexOf('\n', m.index) + 1);
  const nx = /^## \d+\./m.exec(rest);
  return nx ? rest.slice(0, nx.index) : rest;
}
function hasContent(body) {
  return body.split('\n').some(l => {
    const s = l.trim().replace(/^[-*]\s*/, '');
    if (!s || s.startsWith('<!--') || s.startsWith('#') || /^\|?[\s|:-]+\|?$/.test(s)) return false;
    if (/no aplica/i.test(s)) return true;
    if (s.startsWith('|')) return !/^\|\s*Caso\s*\|/.test(s);
    if (/:\s*$/.test(s) || /:\*\*\s*$/.test(s)) return false;
    return true;
  });
}
// Una parte de §3 "no aplica" solo si lo dice su primera línea con contenido.
function saysNotApplicable(body) {
  const first = body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).map(l => l.trim().replace(/^[-*]\s*/, '')).find(l => l && !l.startsWith('#'));
  return !!first && /^no aplica/i.test(first);
}
// Boceto: un bloque de código con contenido que no sea Mermaid.
function hasSketch(body) {
  return [...body.matchAll(/^\s*```([^\n]*)\n([\s\S]*?)^\s*```/gm)].some(m => !/mermaid/i.test(m[1]) && m[2].trim());
}
// Divide §3 por rol; las partes ausentes en CHG anteriores no se exigen.
function designParts(c) {
  const body = sectionBody(c.text, 3);
  if (body === null) return null;
  const clean = body.replace(/<!--[\s\S]*?-->/g, '');
  const heads = [...clean.matchAll(/^### 3\.([123])\b[^\n]*/gm)];
  if (!heads.length) return { ux: clean, ui: null, uxw: null };
  const parts = { ux: null, ui: null, uxw: null };
  const keys = { 1: 'ux', 2: 'ui', 3: 'uxw' };
  heads.forEach((m, i) => { parts[keys[m[1]]] = clean.slice(m.index, heads[i + 1]?.index ?? clean.length); });
  const preface = clean.slice(0, heads[0].index);
  if (parts.ux === null && hasContent(preface)) parts.ux = preface;
  return parts;
}
function validate(c, { forApproval = false } = {}) {
  const errors = [], warnings = [];
  const strict = forApproval ? errors : warnings;
  const req = REQUIRED[c.level];
  req.forEach(n => { if (sectionBody(c.text, n) === null) errors.push(`Falta la sección "## ${n}. ${LABELS[n]}" (nivel ${c.level}).`); });
  if (!STATES[c.state]) errors.push(`Estado desconocido: "${c.state}".`);
  else if (STATES[c.state] !== c.folder) errors.push(`Estado "${c.state}" no corresponde a la carpeta ${c.folder}/ (debería estar en ${STATES[c.state]}/).`);
  if (!c.title || c.title.includes('<')) errors.push('Falta el título del cambio.');
  // CHG-059: identidad única y dependencias que existen.
  const all = listChanges();
  const twins = all.filter(x => x.id === c.id && x.dir !== c.dir);
  // Duplicados heredados entre cambios ya cerrados: el historial no se toca, así que solo se avisa.
  const closedFolder = f => ['done', 'archived'].includes(f);
  if (twins.length) (closedFolder(c.folder) && twins.every(x => closedFolder(x.folder)) ? warnings : errors).push(`ID duplicado: ${c.id} también está en ${twins.map(x => rel(x.dir)).join(', ')}.${closedFolder(c.folder) && twins.every(x => closedFolder(x.folder)) ? ' Son cambios cerrados: el historial se conserva y se citan por su carpeta.' : c.legacy ? ' Conviértelos con: team migrate' : ''}`);
  if (c.legacy && ['to-do', 'in-progress'].includes(c.folder)) warnings.push(`${c.id} usa la numeración antigua (choca entre ramas). Conviértelo con: team migrate`);
  for (const d of c.dependsOn) { const r = resolveChange(d, all); if (r.error) errors.push(`Depende de ${d}, que no existe.`); else if (r.change.dir === c.dir) errors.push('Un cambio no puede depender de sí mismo.'); }
  for (const n of req.filter(n => n <= 6)) {
    const b = sectionBody(c.text, n);
    if (b !== null && !hasContent(b)) strict.push(`§${n} ${LABELS[n]} está vacía (llénala o escribe "No aplica — motivo").`);
  }
  // El boceto solo se exige al aprobar: los CHG ya aprobados no se revalidan con esta regla.
  // CHG-056: en M y L la guardia limita la edición a estos archivos, así que deben estar declarados.
  if (forApproval && ['M', 'L'].includes(c.level) && sectionBody(c.text, 4) !== null && !saysNotApplicable(sectionBody(c.text, 4)) && !allowedPaths(c, '').length) errors.push('§4 no lista archivos en "Archivos a crear / modificar:" (la guardia solo permite editar los archivos declarados).');
  const s3 = sectionBody(c.text, 3);
  if (forApproval && s3 !== null && c.level !== 'XS' && hasContent(s3.replace(/<!--[\s\S]*?-->/g, ''))) {
    const parts = designParts(c);
    if (parts.uxw !== null && !hasContent(parts.uxw)) errors.push('§3.3 Escritura está vacía (llénala o escribe "No aplica — motivo").');
    const applies = [parts.ux, parts.ui].filter(p => p !== null && !saysNotApplicable(p));
    if (applies.length && !hasSketch(s3)) errors.push('§3 describe UI pero no tiene boceto ASCII en un bloque de código (si no hay pantallas, escribe "No aplica — motivo").');
    // Anatomía: con UI, §3.1 nombra la plantilla de página. Se exige solo si el repo ya la definió.
    if (applies.length && !/^\s*-?\s*\**Plantilla:?\**:?\s*\S/im.test(parts.ux || s3)) {
      const ux = path.join(DOCS, 'UX-DESIGN.md');
      const hasAnatomy = fs.existsSync(ux) && /^## Anatom[ií]a\b/m.test(fs.readFileSync(ux, 'utf8'));
      (hasAnatomy ? errors : warnings).push(hasAnatomy
        ? '§3.1 no dice qué plantilla de página usa: agrega "Plantilla: <nombre>" según ## Anatomía de docs/UX-DESIGN.md.'
        : 'Este repo no define ## Anatomía en docs/UX-DESIGN.md: las pantallas nuevas no tienen una estructura común. Defínela con ux-designer.');
    }
  }
  if (c.total === 0) strict.push('§7 no tiene tareas ("- [ ] T1 · ...").');
  c.tasks.forEach(t => {
    const line = t[2];
    const id = (/^(T\d+)/.exec(line) || [])[1] || line.slice(0, 20);
    if (!/Hecho cuando:/i.test(line)) strict.push(`Tarea ${id} sin "Hecho cuando:".`);
    if (!/Resp:/i.test(line)) strict.push(`Tarea ${id} sin "Resp:".`);
  });
  if (c.level === 'L' && !c.text.includes('Dividido en:')) warnings.push('Nivel L: considera dividirlo en varios CHG de nivel M (anota "Dividido en: CHG-…").');
  const open = (sectionBody(c.text, 9) || '').split('\n').filter(l => /\?\s*(→\s*)?$/.test(l.trim()));
  if (open.length) strict.push(`§9 tiene ${open.length} pregunta(s) sin decisión.`);
  return { errors, warnings };
}
// ---------- versión aprobada de la especificación (CHG-050) ----------
// La versión cubre lo que se aprueba (título, nivel, §0-§7 y preguntas o decisiones de §9).
// El avance no la cambia: casillas, §8, historial, lecciones, comentarios ni fines de línea.
const APPROVED_RE = /^\*\*Versión aprobada:\*\*\s*([0-9a-f]{64})\s*$/m;
function specText(text) {
  const t = text.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const tidy = s => s.split('\n').map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const { title, level } = parse(t);
  const parts = [`# ${title}`, `Nivel: ${level}`];
  for (let n = 0; n <= 7; n++) {
    const body = sectionBody(t, n);
    if (body !== null) parts.push(`## ${n}\n${tidy(body.replace(/^(\s*[-*] )\[[xX]\]/gm, '$1[ ]'))}`);
  }
  const decisions = (sectionBody(t, 9) || '').split('\n').map(l => l.trim())
    .filter(l => l && !HISTORY_LINE.test(l) && !/LECCI[ÓO]N/i.test(l) && (/\?/.test(l) || /^[-*]?\s*\**Decisi[óo]n/i.test(l)));
  parts.push(`## 9\n${decisions.join('\n')}`);
  return parts.join('\n\n');
}
const specHash = text => crypto.createHash('sha256').update(specText(text)).digest('hex');
function approvalOf(c) {
  const approved = (APPROVED_RE.exec(c.text.replace(/\r\n?/g, '\n')) || [])[1] || null;
  const current = specHash(c.text);
  return { approved, current, drift: !!approved && approved !== current };
}
function setApprovedVersion(text, hash) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  if (APPROVED_RE.test(text.replace(/\r\n?/g, '\n'))) return text.replace(/^\*\*Versión aprobada:\*\*.*$/m, `**Versión aprobada:** ${hash}`);
  const anchor = /^\*\*Relacionado:\*\*.*$/m.exec(text) || /^\*\*Creado:\*\*.*$/m.exec(text) || /^\*\*Estado:\*\*.*$/m.exec(text);
  const at = anchor.index + anchor[0].length;
  return text.slice(0, at) + `${eol}**Versión aprobada:** ${hash}` + text.slice(at);
}
const removeApprovedVersion = text => text.replace(/^\*\*Versión aprobada:\*\*.*(\r?\n)/m, '');

// ---------- ficha de la propuesta (CHG-050): el mismo CHANGE.md, presentado para aprobar ----------
const plainMd = body => body === null || body === undefined ? null : body.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').replace(/\n{3,}/g, '\n\n').trim();
// Separa una sección por sus etiquetas de plantilla ("- Incluye: …" y sus líneas sangradas).
// Si no reconoce ninguna, devuelve null y la ficha usa la sección cruda.
function labeled(body, labels) {
  if (!body) return null;
  const found = {};
  let key = null, dropped = false;
  for (const line of body.split('\n')) {
    const top = /^[-*]\s+\**([^:*\n]+?)\**:\**\s*(.*)$/.exec(line);
    const match = top && Object.entries(labels).find(([, re]) => re.test(top[1].trim()));
    if (match) { key = match[0]; found[key] = top[2] ? [top[2]] : []; continue; }
    if (/^[-*]\s/.test(line) || /^#/.test(line)) key = null;
    if (key) found[key].push(line.replace(/^ {2}/, ''));
    else if (line.trim()) dropped = true;
  }
  // Nunca se pierde detalle: si algo no cabe en una etiqueta, la ficha muestra la sección completa.
  if (!Object.keys(found).length || dropped) return null;
  return Object.fromEntries(Object.keys(labels).map(k => [k, found[k] ? found[k].join('\n').trim() || null : null]));
}
const PARTS = [['simple', 'En palabras simples'], ['problema', 'Problema y resultado'], ['alcance', 'Alcance'], ['decisiones', 'Decisiones'], ['como-se-vera', 'Cómo se verá'], ['impacto', 'Impacto técnico'], ['criterios', 'Criterios de aceptación'], ['comprobacion', 'Cómo se comprobará'], ['tareas', 'Tareas']];
const countItems = md => !md ? 0 : Math.max(md.split('\n').filter(l => /^\s*(?:[-*]|\d+[.)])\s+\S/.test(l)).length, 1);
function proposalOf(c) {
  const text = c.text.replace(/\r\n?/g, '\n');
  const section = n => plainMd(sectionBody(text, n));
  const version = approvalOf(c);
  const readiness = ['Borrador', 'Aprobado'].includes(c.state)
    ? validate({ ...c, state: 'Borrador', folder: 'to-do' }, { forApproval: true })
    : validate(c);
  const base = {
    id: c.id, title: c.title, level: c.level, state: c.state, folder: c.folder, file: rel(c.file),
    approvedOn: ((/\*\*Aprobado:\*\*\s*(\d{4}-\d{2}-\d{2})/.exec(text) || [])[1]) || null,
    version: { ...version, legacy: !version.approved && !['Borrador'].includes(c.state) && c.level !== 'XS' },
    readiness: { ready: !readiness.errors.length, errors: readiness.errors, warnings: readiness.warnings },
    simple: c.level === 'XS',
  };
  const tasks = c.tasks.map(t => ({
    id: (/^(T\d+)/.exec(t[2]) || [])[1] || '',
    title: t[2].split('—')[0].replace(/^T\d+\s*·\s*/, '').trim(),
    resp: canonicalRole((/Resp:\s*([^—]+)/.exec(t[2]) || [])[1]?.trim() || ''),
    done: t[1] !== ' ',
  }));
  const s9 = (section(9) || '').split('\n').map(l => l.trim()).filter(l => /^[-*]\s/.test(l)).map(l => l.replace(/^[-*]\s+/, ''));
  const notes = s9.filter(l => !HISTORY_ENTRY.test(l) &&!/^LECCI[ÓO]N/i.test(l));
  const pending = notes.filter(l => /\?\s*(→\s*)?$/.test(l));
  const decisions = notes.filter(l => !pending.includes(l) && (/\?\s*→/.test(l) || /^\**Decisi[óo]n/i.test(l) || /^CRÍTICO:/.test(l)));
  if (base.simple) return { ...base, blocks: { simple: section(0), tasks, decisions, pending } };

  const product = section(2);
  const productParts = labeled(product, { problem: /^problema/i, includes: /^incluye/i, excludes: /^no incluye/i, criteria: /^criterios/i });
  const design = section(3);
  const fences = [...(design || '').matchAll(/^\s*```([^\n]*)\n([\s\S]*?)^\s*```/gm)];
  const parts = designParts({ ...c, text });
  const designApplies = !!design && [parts?.ux, parts?.ui].some(p => p != null && !saysNotApplicable(p));
  const notApplicable = design && !designApplies ? (/no aplica[^\n]*/i.exec(design) || [''])[0].replace(/^[-*\s]+/, '') : null;
  const technical = section(4);
  const tests = section(5);
  const testCommand = (/Comando para verificar:\s*`?([^`\n]+?)`?\s*$/m.exec(tests || '') || [])[1]?.trim() || null;
  // CHG-051: partes que se revisan una a una. Cada una con el hash de lo que muestra,
  // sus faltantes (errores de validate de su §) y los ajustes pedidos para ella.
  const raw = !productParts && product;
  const partText = {
    simple: section(0),
    problema: [section(1), raw ? product : productParts?.problem].filter(Boolean).join('\n\n') || null,
    alcance: productParts ? [productParts.includes, productParts.excludes].map(x => x || '').join('\n---\n') : null,
    decisiones: [...decisions, ...pending].join('\n'),
    'como-se-vera': design,
    impacto: technical,
    criterios: productParts ? productParts.criteria || '' : null,
    comprobacion: tests,
    tareas: (sectionBody(text, 7) || '').replace(/<!--[\s\S]*?-->/g, '').replace(/^(\s*[-*] )\[[xX]\]/gm, '$1[ ]'),
  };
  const sectionPart = { 0: 'simple', 1: 'problema', 2: productParts ? 'alcance' : 'problema', 3: 'como-se-vera', 4: 'impacto', 5: 'comprobacion', 7: 'tareas' };
  const issueOf = e => /pregunta\(s\) sin decisión/.test(e) ? 'decisiones'
    : /^(§7|Tarea T?\d*)/.test(e) ? 'tareas' : sectionPart[(/§(\d)/.exec(e) || [])[1]] || null;
  const partList = PARTS.filter(([key]) => partText[key] !== null && partText[key] !== undefined && (key !== 'como-se-vera' || design !== null)).map(([key, title]) => {
    const body = partText[key].split('\n').map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return {
      key, title, hash: crypto.createHash('sha256').update(`${key}\n${body}`).digest('hex'),
      issues: readiness.errors.filter(e => issueOf(e) === key),
      pending: pending.filter(q => q.includes(`· ${title}:`)),
    };
  });
  return {
    ...base,
    parts: partList,
    general: readiness.errors.filter(e => !issueOf(e) || !partList.some(p => p.key === issueOf(e))),
    counts: { criteria: countItems(productParts?.criteria), tasks: tasks.length, decisions: decisions.length, pending: pending.length },
    blocks: {
      simple: section(0),
      summary: section(1),
      product: productParts ? { ...productParts, raw: null } : product ? { raw: product } : null,
      design: design === null ? null : {
        applies: designApplies, notApplicable,
        sketches: fences.filter(m => !/mermaid/i.test(m[1]) && m[2].trim()).map(m => m[2].replace(/\n$/, '')),
        diagrams: fences.filter(m => /mermaid/i.test(m[1])).map(m => m[2].replace(/\n$/, '')),
        detail: design.replace(/^\s*```[^\n]*\n[\s\S]*?^\s*```\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim(),
      },
      technical: technical === null ? null : { ...(labeled(technical, { files: /^archivos/i, approach: /^enfoque/i, risks: /^riesgos/i, untouched: /^qu[ée] no tocar/i }) || {}), raw: technical },
      tests: tests === null ? null : { command: testCommand, raw: tests },
      tasks, decisions, pending,
    },
  };
}
function proposalCommand(args) {
  const c = find(args.find(a => !a.startsWith('--')));
  const p = proposalOf(c);
  if (args.includes('--json')) { out(JSON.stringify(p)); return; }
  out(`${p.id} · ${p.title} · ${p.level} · ${p.state}`);
  if (p.version.drift) out(`⚠ La especificación cambió después de aprobarse (${p.version.approved.slice(0, 12)} → ${p.version.current.slice(0, 12)}).`);
  else if (p.version.approved) out(`Versión aprobada: ${p.version.approved.slice(0, 12)}${p.approvedOn ? ` (${p.approvedOn})` : ''}`);
  else if (p.version.legacy) out('Aprobado antes de registrar versiones.');
  if (['Borrador', 'Aprobado'].includes(p.state)) out(p.readiness.ready ? `● Lista para aprobar · versión ${p.version.current.slice(0, 12)}` : '▲ Falta para aprobar:');
  else if (!p.readiness.ready) out('▲ La estructura del cambio tiene problemas:');
  p.readiness.errors.forEach(e => out(`  ✖ ${e}`));
  p.readiness.warnings.forEach(w => out(`  ⚠ ${w}`));
  if (p.simple) { out('\nXS: sin ficha. En palabras simples:'); out(p.blocks.simple || '—'); return; }
  const b = p.blocks;
  const show = (title, md) => { if (md) out(`\n${title}\n${md}`); };
  show('En palabras simples', b.simple);
  show('Resumen', b.summary);
  if (b.product?.raw) show('Producto', b.product.raw);
  else if (b.product) { show('Problema', b.product.problem); show('Incluye', b.product.includes); show('No incluye', b.product.excludes); show('Criterios de aceptación', b.product.criteria); }
  if (b.design) out(`\nCómo se verá: ${b.design.applies ? `${b.design.sketches.length} boceto(s), ${b.design.diagrams.length} diagrama(s)` : b.design.notApplicable || 'No aplica'}`);
  if (b.technical) show('Impacto técnico', b.technical.files || b.technical.raw);
  if (b.tests) out(`\nCómo se comprobará: ${b.tests.command || 'sin comando'}`);
  out(`\nDecisiones: ${b.decisions.length} · Pendientes: ${b.pending.length} · Tareas: ${b.tasks.length}`);
  b.pending.forEach(q => out(`  ? ${q}`));
}

function report(c, r) {
  if (!r.errors.length && !r.warnings.length) { out(`✔ ${c.id} válido.`); return; }
  r.errors.forEach(e => out(`✖ ${e}`));
  r.warnings.forEach(w => out(`⚠ ${w}`));
}


// ---------- actividad por CHG: una sola fuente y una escritura atómica ----------
const ACTIVITY_STATES = ['En curso', 'Bloqueada', 'Pausada', 'Terminada'];
const ACTIVITY_ROLES = ['team', 'developer', 'product-manager', 'ux-designer', 'ui-designer', 'ux-writer', 'software-architect', 'qa-tester', 'tech-writer', 'security-reviewer', 'performance-engineer'];
function activityEvents(text) {
  return [...(sectionBody(text, 8) || '').matchAll(/<!-- team:activity:([A-Za-z0-9+/=]+) -->/g)].map(m => {
    const event = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
    if (event.v !== 1 || !['session', 'report'].includes(event.type)) throw new Error('Registro de actividad incompatible.');
    return event;
  });
}
function activityView(c) {
  const events = activityEvents(c.text);
  const sessions = events.filter(e => e.type === 'session').map(s => ({ ...s, current: events.filter(e => e.type === 'report' && e.session === s.session).at(-1) || null }));
  const tasks = [...(sectionBody(c.text, 7) || '').replace(/<!--[\s\S]*?-->/g, '').matchAll(/^- \[([ xX])\] (T\d+)\b(.*)$/gm)].map(m => ({ id: m[2], title: m[3].split('—')[0].replace(/^\s*·\s*/, '').trim(), done: m[1] !== ' ', role: canonicalRole(/Resp:\s*([\w-]+)/.exec(m[3])?.[1] || '') }));
  return { change: c.id, state: c.state, next: nextStep({ ...c, ...parse(c.text) }), log: (sectionBody(c.text, 8) || '').split(/\r?\n/).filter(l => l.startsWith('- ')).slice(-5).map(l => l.slice(2).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))), hash: crypto.createHash('sha256').update(c.text).digest('hex'), tasks, sessions, history: events.filter(e => e.type === 'report').reverse() };
}
function activityCommand(args) {
  const [operation, id, ...flags] = args;
  const opt = {};
  const valued = ['--role', '--tool', '--session', '--task', '--state', '--message', '--verification', '--actor', '--hash'];
  for (let i = 0; i < flags.length; i++) {
    const key = flags[i];
    if (key === '--json') { opt.json = true; continue; }
    if (!valued.includes(key) || !flags[i + 1] || flags[i + 1].startsWith('--')) fail(`Opción de actividad inválida: ${key}`);
    opt[key.slice(2)] = flags[++i];
  }
  if (!['list', 'session', 'report'].includes(operation)) fail('Uso: activity list|session|report CHG-ID (team help activity).');
  const original = find(id);
  if (operation === 'list') {
    try {
      const view = activityView(original);
      out(opt.json ? JSON.stringify(view) : JSON.stringify(view, null, 2));
    } catch (e) { fail(e.message); }
    return;
  }
  const lock = path.join(original.dir, '.activity.lock');
  let fd, temporary;
  try {
    try { fd = fs.openSync(lock, 'wx'); } catch (e) { if (e.code === 'EEXIST') throw new Error('Otro reporte está guardándose. Reintenta; no se modificó el cambio.'); throw e; }
    const text = fs.readFileSync(original.file, 'utf8');
    if (opt.hash && crypto.createHash('sha256').update(text).digest('hex') !== opt.hash) throw new Error('El cambio fue actualizado. Recarga y revisa antes de guardar.');
    const c = { ...original, text, ...parse(text) };
    if (!['Borrador', 'Aprobado', 'En desarrollo', 'En verificación'].includes(c.state) || STATES[c.state] !== c.folder) throw new Error('Este cambio no admite nuevos reportes en su estado actual.');
    if (sectionBody(text, 8) === null) throw new Error('Falta §8 Bitácora.');
    const view = activityView(c);
    const clean = (key, max = 2000) => {
      const value = (opt[key] || '').trim();
      if (!value || value.length > max || (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) || (!['message', 'verification'].includes(key) && /[\r\n]/.test(value)))) throw new Error(`${key}: escribe de 1 a ${max} caracteres válidos.`);
      return value;
    };
    const actor = process.env.TEAM_ACTOR === 'panel' ? clean('actor', 120) : (opt.actor ? clean('actor', 120) : null);
    let event;
    if (operation === 'session') {
      const role = clean('role', 80), tool = clean('tool', 120);
      if (!ACTIVITY_ROLES.includes(role)) throw new Error('Rol de sesión desconocido.');
      event = { v: 1, type: 'session', session: crypto.randomUUID(), role, tool, at: new Date().toISOString(), actor };
    } else {
      const session = view.sessions.find(s => s.session === opt.session);
      if (!session) throw new Error('La sesión no existe en este cambio.');
      const task = view.tasks.find(t => t.id === opt.task);
      if (!task) throw new Error('La tarea no existe en §7.');
      if (session.role !== task.role) throw new Error('El rol de la sesión no corresponde al responsable de la tarea.');
      if (!ACTIVITY_STATES.includes(opt.state)) throw new Error('Estado inválido: En curso, Bloqueada, Pausada o Terminada.');
      if (session.role === 'developer' && c.state !== 'En desarrollo') throw new Error('Developer solo reporta tareas en un CHG En desarrollo.');
      if (session.role === 'qa-tester' && c.state !== 'En verificación') throw new Error('QA solo reporta tareas en un CHG En verificación.');
      const message = clean('message');
      const verification = opt.state === 'Terminada' ? clean('verification') : '';
      // Un reintento de finalización nunca genera otra entrada ni vuelve a marcar la tarea.
      if (task.done) {
        const previous = view.history.find(e => e.task === task.id && e.state === 'Terminada');
        if (opt.state === 'Terminada' && previous?.session === session.session && previous.message === message && previous.verification === verification && previous.actor === actor) {
          out(JSON.stringify({ ...view, event: previous, unchanged: true })); return;
        }
        throw new Error('La tarea ya está terminada; no se alteró su historial.');
      }
      event = { v: 1, type: 'report', session: session.session, task: task.id, state: opt.state, message, verification, at: new Date().toISOString(), actor };
    }
    const plain = value => String(value).replace(/[\r\n]+/g, ' ').replace(/[<>&`*_\[\]\\]/g, ch => `&#${ch.charCodeAt(0)};`);
    const line = event.type === 'session'
      ? `Sesión ${event.session} · ${event.role} · ${event.tool}`
      : `${event.session} · ${event.task} · ${event.state} — ${event.message}${event.verification ? ' · Verificación: ' + event.verification : ''}`;
    const record = `\n- ${event.at} — ${plain(line)}${actor ? ' · Reportado por: ' + plain(actor) + ' (persona)' : ' · Reportado por el agente'}\n<!-- team:activity:${Buffer.from(JSON.stringify(event)).toString('base64')} -->\n`;
    let updated = text.replace(/(^## 8\.[^\n]*\n)([\s\S]*?)(?=^## \d+\.|$(?![\s\S]))/m, (_, head, body) => head + body.trimEnd() + '\n' + record + '\n');
    if (event.state === 'Terminada') {
      const section = sectionBody(updated, 7);
      const masked = section.replace(/<!--[\s\S]*?-->/g, comment => comment.replace(/[^\r\n]/g, ' '));
      const match = new RegExp(`^- \\[ \\] ${event.task}\\b`, 'm').exec(masked);
      if (!match) throw new Error('No se pudo localizar la casilla de la tarea.');
      updated = updated.replace(section, section.slice(0, match.index + 3) + 'x' + section.slice(match.index + 4));
    }
    if (fs.readFileSync(original.file, 'utf8') !== text) throw new Error('El archivo cambió mientras se preparaba el reporte. Reintenta.');
    temporary = path.join(c.dir, `.activity-${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(temporary, updated, { flag: 'wx' });
    // Revisión final para escritores que no usan el bloqueo de actividad.
    if (fs.readFileSync(c.file, 'utf8') !== text) throw new Error('El archivo cambió; no se guardó el reporte.');
    fs.renameSync(temporary, c.file);
    temporary = null;
    out(JSON.stringify({ ...activityView({ ...c, text: updated }), event }));
  } catch (e) {
    process.stderr.write('✖ ' + e.message + '\n'); process.exitCode = 1;
  } finally {
    if (temporary) fs.rmSync(temporary, { force: true });
    if (fd !== undefined) { fs.closeSync(fd); fs.rmSync(lock, { force: true }); }
  }
}

// ---------- plan del equipo (CHG-059) ----------
// El estado de los cambios se calcula al vuelo desde cada CHANGE.md: no se guarda en un archivo compartido,
// así dos ramas no chocan. docs/TEAM_PLAN.md queda solo para el roadmap que escribe la persona.
const PLAN_TABLE_RE = /<!-- team:table:start -->[\s\S]*?<!-- team:table:end -->/;
function planRows(all = false) {
  const list = listChanges();
  return list.filter(c => all || !['done', 'archived'].includes(c.folder)).map(c => {
    const deps = c.dependsOn.map(ref => {
      const r = resolveChange(ref, list);
      return r.change ? { ref, id: r.change.id, state: r.change.state, closed: r.change.state === 'Cerrado' } : { ref, id: null, state: null, closed: false, missing: true };
    });
    return { id: c.id, legacyId: c.legacyId, level: c.level, title: c.title, folder: c.folder, state: c.state, done: c.done, total: c.total, author: c.author, created: c.created, dependsOn: deps, blockedBy: deps.filter(d => !d.closed).map(d => d.id || d.ref) };
  });
}
function planCommand(args) {
  needInit();
  const rows = planRows(args.includes('--all'));
  if (args.includes('--json')) { out(JSON.stringify({ changes: rows }, null, 2)); return; }
  if (!rows.length) { out('No hay cambios abiertos. Crea uno con: team new "título"'); return; }
  out('| CHG | Nivel | Título | Estado | Tareas | Depende de | Autor |');
  out('|---|---|---|---|---|---|---|');
  rows.forEach(r => out(`| ${r.id}${r.legacyId ? ` (antes ${r.legacyId})` : ''} | ${r.level} | ${r.title} | ${r.state} | ${r.done}/${r.total} | ${r.dependsOn.map(d => d.id ? `${d.id}${d.closed ? '' : ' ⏳'}` : `${d.ref} ✖`).join(', ') || '—'} | ${r.author || '—'} |`));
  const waiting = rows.filter(r => r.blockedBy.length);
  if (waiting.length) out(`\n⏳ Esperan dependencias sin cerrar: ${waiting.map(r => `${r.id} ← ${r.blockedBy.join(', ')}`).join(' · ')}`);
  out('\nPrioridades y roadmap: docs/TEAM_PLAN.md (lo escribe la persona).');
}
function planTemplate() {
  return `# Plan del equipo

> El estado de cada cambio vive en su CHANGE.md y se consulta con \`team plan\` (o en el panel). Este archivo es solo para el roadmap: prioridades, ideas que aún no son un CHG y decisiones. El CLI no lo modifica.

## Prioridades y dependencias

## Decisiones y lecciones
`;
}
// Quita la tabla generada de versiones anteriores y deja el resto del archivo como estaba.
function planWithoutTable(text) {
  if (!PLAN_TABLE_RE.test(text)) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return text.replace(/^> Tabla generada por .*\r?\n(\r?\n)?/m, '')
    .replace(/^_Última actualización:.*_\r?\n(\r?\n)?/m, '')
    .replace(PLAN_TABLE_RE, `> El estado de los cambios se consulta con \`team plan\` (o en el panel): ya no se guarda en este archivo para que las ramas no choquen. Este archivo queda para el roadmap.`)
    .replace(/\r?\n/g, eol);
}

function nowTime() { const d = new Date(); return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function gitAuthor() {
  if (process.env.TEAM_AUTHOR) return process.env.TEAM_AUTHOR;
  try { return execSync('git config user.name', { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' }).trim(); } catch { return ''; }
}
function header(id, title, level, state, model, meta = {}) {
  return `# ${id} · ${title}
**Estado:** ${state}
**Nivel:** ${level}
**Modelo sugerido:** ${model}
<!-- Estados, nivel e ID se cambian SOLO con node .claude/team.mjs. Modelo: un perfil de docs/TEAM_MODELS.md. Depende de: IDs de otros CHG separados por comas. -->
**Creado:** ${nowTime()} · **Aprobado:** ${state === 'Borrador' ? '—' : today()} · **Cerrado:** —
**Autor:** ${meta.author || '—'}
**Depende de:** ${(meta.depends || []).join(', ') || '—'}
**Relacionado:** —

## 0. En palabras simples
<!-- Para el usuario: sin jerga. Si no se entiende en 30 segundos, reescríbelo. -->
- Qué vas a ver distinto:
- Cómo comprobarlo tú:
`;
}
const S_SUMMARY = `
## 1. Resumen
<!-- Qué y por qué, 2-3 líneas. Agrega solo la sección del rol afectado (## 3. UX/UI, ## 4. Diseño técnico o ## 5. Pruebas) si hace falta. Si hay UI, §3 lleva un boceto ASCII de la zona que cambia. -->
`;
const FULL_ROLES = `
## 1. Resumen
<!-- Qué se cambia y por qué (3-5 líneas). Entendimiento aprobado por el usuario. -->

## 2. Producto (product-manager)
- Problema / usuario:
- Incluye:
- No incluye:
- Criterios de aceptación (Dado/Cuando/Entonces):

## 3. UX/UI
<!-- Sin pantallas: escribe "No aplica — motivo" en cada parte. Con UI, approve exige un boceto ASCII en un bloque de código. Si hay flujo, agrega un diagrama en un bloque mermaid. -->
### 3.1 Experiencia (ux-designer)
- Flujo y cantidad de pasos:
- Qué contiene cada pantalla y qué es lo más importante:
- Estados (vacío / carga / error / éxito / validaciones):
- Información necesaria y momento de presentación:
- Accesibilidad de uso (teclado, foco, errores):

### 3.2 Visual (ui-designer)
- Distribución:
- Componentes existentes a reutilizar (ruta):
- Jerarquía, color, tipografía y espaciado (tokens):
- Responsive y contraste:

### 3.3 Escritura (ux-writer)
- Ubicación y estado:
- Textos finales (variables y variantes):
- Reglas de docs/UX-WRITING.md aplicadas:
- Criterios de aceptación de los textos:

## 4. Diseño técnico (software-architect)
- Archivos a crear / modificar:
- Enfoque y patrones a seguir:
- Riesgos y mitigación:
- Qué NO tocar:

## 5. Pruebas (qa-tester)
| Caso | Tipo | Nivel | Test |
|---|---|---|---|
- Comando para verificar:
- Regresión a vigilar:

## 6. Documentación (tech-writer)
- Docs a actualizar:
`;
function tail(firstTask) {
  return `
<!-- team:context:tracking -->
## 7. Tareas
<!-- Primero lo que cambia para el usuario; el detalle técnico después. Formato:
- [ ] T1 · qué cambia (en simple) — Resp: developer — Modelo: perfil — Archivos: … — Hecho cuando: … -->
${firstTask || ''}
## 8. Bitácora de implementación (developer)

## 9. Preguntas abiertas, decisiones e historial
`;
}
function changeTemplate(id, title, level, model, meta) {
  const body = level === 'S' ? S_SUMMARY : FULL_ROLES;
  return header(id, title, level, 'Borrador', model, meta) + body + tail() + `- ${today()} — Creado en to-do/ (Borrador, nivel ${level})\n`;
}
function quickTemplate(id, title, model, meta) {
  return header(id, title, 'XS', 'En desarrollo', model, meta)
    .replace('- Qué vas a ver distinto:', `- Qué vas a ver distinto: ${title}`)
    .replace('- Cómo comprobarlo tú:', '- Cómo comprobarlo tú: revisarlo en la pantalla afectada')
    + tail(`- [ ] T1 · ${title} — Resp: developer — Hecho cuando: el usuario lo confirma`)
    + `- ${today()} — Cambio rápido (XS) aprobado por solicitud directa del usuario → in-progress/\n`;
}

function modelsTemplate() {
  return `# Modelos del equipo
_Última revisión: ${today()}_

Perfiles que usan el triage y las tareas ("Modelo sugerido: perfil"). Edítalos desde el panel (\`team ui\` › Modelos), que solo ofrece lo disponible, o editando solo esta tabla.

| Perfil | Para qué | Proveedor / modelo | Esfuerzo | Modo |
|---|---|---|---|---|
| rapido | XS, textos, ajustes de UI, tareas mecánicas | | | |
| local | cambios acotados de código sin datos sensibles; trabajo offline | | | |
| estandar | S y M: implementación normal | | | |
| razonamiento | L, arquitectura, depuración difícil, crítica | | | |

## Reglas
- Por defecto: XS → rapido · S → estandar · M → estandar (diseño con razonamiento) · L → razonamiento.
- Código o datos sensibles → nunca a un proveedor no autorizado.
`;
}

// ---------- init ----------
const CLAUDE_BLOCK = `<!-- team:start -->
## Cómo trabaja este repo (equipo de skills)
- Lineamientos: \`docs/PRODUCT.md\`, \`docs/ARCHITECTURE.md\`, \`docs/UX-DESIGN.md\`, \`docs/UI-DESIGN.md\`, \`docs/UX-WRITING.md\`, \`docs/TESTING.md\`, \`docs/DOCUMENTATION.md\`. Respétalos siempre.
- Contexto: al iniciar conversación carga reglas comunes e índice con \`node .claude/team.mjs context\`; después comprueba \`context --index --json\` y reutiliza contenido vigente. Selecciona secciones pertinentes y lecciones por tarea. Registra fuentes y evidencia con \`team context record/evidence\`; QA contrasta originales y registra \`team context review\`. Tras compactación vuelve a cargar contexto. Si el CLI antiguo no tiene context, lee los originales completos.
- Hallazgos por rol: \`docs/backlog/*.md\`. Cambios a implementar: \`docs/backlog/{to-do,in-progress,done,archived}/CHG-ID-*/CHANGE.md\`.
- Punto de entrada para el usuario: la skill \`team\` (Claude Code: \`/team\` · Codex: \`$team\`) elige el rol.
- Ruta predeterminada: en este proyecto, toda solicitud de cambio sin skill explícita entra por Team; lee su SKILL.md y coordina el cambio sin exigir su invocación. Las consultas generales se responden normalmente. Una skill explícita conserva su destino y las compuertas de Team.
- OpenSpec solo participa por petición explícita del usuario; su presencia no activa su flujo. Conserva el CHG y las aprobaciones de Team, referencia sus documentos sin duplicar tareas ni estados. Si otras instrucciones exigen una ruta automática distinta, presenta la contradicción antes de actuar; no la resuelvas por orden de lectura.
- Todo cambio de código pasa por un CHG aprobado: la skill \`team\` lo especifica y \`developer\` lo implementa (Claude Code: \`/nombre\` · Codex: \`$nombre\` · Gemini: pide usar la skill por su nombre).
- Estados, IDs y movimientos SOLO con \`node .claude/team.mjs\` (\`help\` para ver todo). Los IDs son \`CHG-AAAA-MM-DD-CLAVE-xx\` (fecha, clave del módulo y la función, sufijo al azar; sin numeración compartida, seguros entre ramas); el estado de los cambios se consulta con \`team plan\` y \`docs/TEAM_PLAN.md\` es solo roadmap. \`loop\` y \`critique\` son opcionales y solo los inicia el usuario. Modelos por perfil: \`docs/TEAM_MODELS.md\`.
- Regla para cualquier agente: no edites archivos fuera de \`docs/\` si no hay un CHG "En desarrollo" (\`node .claude/team.mjs status\`). En Claude Code lo impone un hook (\`.claude/hooks/team-guard.mjs\`); donde no hay hook (Cowork, Codex, Gemini) ejecuta \`node .claude/team.mjs status\` antes de editar fuera de \`docs/\` y, sin un CHG En desarrollo, no edites. Nunca la desactives sin permiso del usuario.
- Señal de vida: en Claude Code el arnés anota la sesión (hook \`.claude/hooks/team-beat.mjs\`). En Cowork, Codex o Gemini avisa con \`node .claude/team.mjs beat --tool <herramienta>\` al empezar, \`--state esperando\` al devolver el turno y \`--state fin\` al terminar (\`team help beat\`).
- Si el perfil dice \`workspace: cowork\` (\`node .claude/team.mjs profile --json\`), la persona no tiene terminal: nunca le pidas ejecutar comandos; hazlo tú o indícale el botón del panel (\`team ui\`).
<!-- team:end -->`;

// CHG-053: hooks del latido del arnés (Claude Code). No tocan la guardia ni otros hooks y no se duplican.
const BEAT_CMD = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/team-beat.mjs"';
// PreToolUse Agent|Task marca el inicio de un subagente (CHG-2026-12-14-EVENTOS-EJECUCION-ROLES-07); la guardia sigue aparte.
const BEAT_EVENTS = { SessionStart: null, UserPromptSubmit: null, PreToolUse: 'Agent|Task', PostToolUse: '*', Stop: null, SessionEnd: null };
function ensureBeatHooks(settings) {
  let changed = false;
  settings.hooks ??= {};
  for (const [event, matcher] of Object.entries(BEAT_EVENTS)) {
    settings.hooks[event] ??= [];
    if (JSON.stringify(settings.hooks[event]).includes('team-beat.mjs')) continue;
    settings.hooks[event].push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: BEAT_CMD, timeout: 5 }] });
    changed = true;
  }
  return changed;
}

function init() {
  const created = [];
  for (const f of FOLDERS) {
    const d = path.join(BK, f);
    if (!fs.existsSync(d)) { fs.mkdirSync(d, { recursive: true }); created.push(rel(d) + '/'); }
    const keep = path.join(d, '.gitkeep');
    if (!fs.existsSync(keep)) fs.writeFileSync(keep, '');
  }
  if (!fs.existsSync(path.join(DOCS, 'TEAM_PLAN.md'))) { fs.mkdirSync(DOCS, { recursive: true }); fs.writeFileSync(path.join(DOCS, 'TEAM_PLAN.md'), planTemplate()); created.push('docs/TEAM_PLAN.md'); }
  if (!fs.existsSync(CONFIG_FILE)) { fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true }); fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n'); created.push('.claude/team.json (config de loop, opcional)'); }
  const mf = path.join(DOCS, 'TEAM_MODELS.md');
  if (!fs.existsSync(mf)) { fs.writeFileSync(mf, modelsTemplate()); created.push('docs/TEAM_MODELS.md (completa tus proveedores)'); }

  const cdir = path.join(ROOT, '.claude');
  fs.mkdirSync(path.join(cdir, 'hooks'), { recursive: true });
  const cliDest = path.join(cdir, 'team.mjs');
  if (path.resolve(SELF) !== path.resolve(cliDest)) { const ex = fs.existsSync(cliDest); fs.copyFileSync(SELF, cliDest); created.push('.claude/team.mjs' + (ex ? ' (actualizado)' : '')); }
  const guardSrc = path.join(path.dirname(SELF), 'team-guard.mjs');
  const guardDest = path.join(cdir, 'hooks', 'team-guard.mjs');
  if (fs.existsSync(guardSrc) && path.resolve(guardSrc) !== path.resolve(guardDest)) { const ex = fs.existsSync(guardDest); fs.copyFileSync(guardSrc, guardDest); created.push('.claude/hooks/team-guard.mjs' + (ex ? ' (actualizado)' : '')); }
  const beatSrc = path.join(path.dirname(SELF), 'team-beat.mjs');
  const beatDest = path.join(cdir, 'hooks', 'team-beat.mjs');
  if (fs.existsSync(beatSrc) && path.resolve(beatSrc) !== path.resolve(beatDest)) { const ex = fs.existsSync(beatDest); fs.copyFileSync(beatSrc, beatDest); created.push('.claude/hooks/team-beat.mjs' + (ex ? ' (actualizado)' : '')); }

  const sfile = path.join(cdir, 'settings.json');
  let settings = {};
  if (fs.existsSync(sfile)) { try { settings = JSON.parse(fs.readFileSync(sfile, 'utf8')); } catch { fail('.claude/settings.json no es JSON válido; corrígelo y repite.'); } }
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const cmd = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/team-guard.mjs"';
  const already = JSON.stringify(settings.hooks.PreToolUse).includes('team-guard.mjs');
  if (!already) settings.hooks.PreToolUse.push({ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: cmd }] });
  const beat = fs.existsSync(path.join(cdir, 'hooks', 'team-beat.mjs')) && ensureBeatHooks(settings);
  if (!already || beat) {
    fs.writeFileSync(sfile, JSON.stringify(settings, null, 2) + '\n');
    created.push(`.claude/settings.json (${[!already && 'hook team-guard', beat && 'latido del arnés'].filter(Boolean).join(' y ')})`);
  }

  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) {
    const file = path.join(ROOT, f);
    const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (cur.includes('<!-- team:start -->')) continue;
    fs.writeFileSync(file, (cur ? cur.replace(/\s*$/, '\n\n') : '') + CLAUDE_BLOCK + '\n');
    created.push(`${f} (bloque del equipo)`);
  }
  registerProjects([ROOT]);
  out(created.length ? '✔ Inicializado:\n  ' + created.join('\n  ') : '✔ Ya estaba inicializado; nada que hacer.');
  out('Lineamientos de cada rol: se crean con sus skills, con una entrevista corta (requieren aprobación).');
  out('Siguiente: abre `team ui` (vista Empezar) o escribe `/team empezar` en tu CLI de IA.');
}


// ---------- registro de proyectos ----------
const REGISTRY = path.join(process.env.AGENT_TEAM_HOME || path.join(os.homedir(), '.agent-team'), 'projects.json');
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function loadProjects() {
  if (!fs.existsSync(REGISTRY)) return [];
  try { return JSON.parse(fs.readFileSync(REGISTRY, 'utf8')).projects || []; }
  catch { fail(`${REGISTRY} no es JSON válido; corrígelo o bórralo.`); }
}
function saveProjects(list) {
  fs.mkdirSync(path.dirname(REGISTRY), { recursive: true });
  fs.writeFileSync(REGISTRY, JSON.stringify({ projects: list }, null, 2) + '\n');
}
function registerProjects(roots) {
  const list = loadProjects();
  const added = roots.map(r => path.resolve(r)).filter(r => !list.some(x => samePath(x, r)));
  if (added.length) saveProjects([...list, ...added]);
  return added;
}
// Perfil personal y global (fuera de git): cómo llamar a la persona, su rol y cuánto detalle prefiere.
const PROFILE = path.join(path.dirname(REGISTRY), 'profile.json');
const PROFILE_FIELDS = { nombre: null, alias: null, rol: null, detalle: ['breve', 'normal', 'detallado'], idioma: null, workspace: ['cli', 'cowork'] };
// CHG-036: "…" es el texto de ejemplo de los comandos copiados, nunca un dato real.
const isPlaceholder = v => /^(…|\.\.\.)$/.test(String(v || '').trim());
function loadProfile() {
  if (!fs.existsSync(PROFILE)) return null;
  try { return JSON.parse(fs.readFileSync(PROFILE, 'utf8')); } catch { fail(`${PROFILE} no es JSON válido; corrígelo o bórralo.`); }
}
function profileCommand(args) {
  if (args[0] === 'set') {
    const pairs = args.slice(1);
    if (!pairs.length) fail('Uso: profile set alias="Ed" rol="líder técnico" detalle=breve');
    const profile = loadProfile() || {};
    for (const pair of pairs) {
      const i = pair.indexOf('=');
      const key = i > 0 ? pair.slice(0, i).trim() : '';
      const value = pair.slice(i + 1).trim().replace(/^["']|["']$/g, '');
      if (!(key in PROFILE_FIELDS)) fail(`Campo desconocido: ${key || pair}. Campos: ${Object.keys(PROFILE_FIELDS).join(', ')}.`);
      if (PROFILE_FIELDS[key] && !PROFILE_FIELDS[key].includes(value)) fail(`${key} debe ser: ${PROFILE_FIELDS[key].join(', ')}.`);
      if (isPlaceholder(value)) fail(`${key} no puede ser el texto de ejemplo «…».`);
      if (value) profile[key] = value; else delete profile[key];
    }
    if (!profile.alias && !profile.nombre) fail('El perfil necesita alias o nombre.');
    fs.mkdirSync(path.dirname(PROFILE), { recursive: true });
    fs.writeFileSync(PROFILE, JSON.stringify(profile, null, 2) + '\n');
    out(`✔ Perfil guardado en ${PROFILE}`);
    return;
  }
  const profile = loadProfile();
  if (args.includes('--json')) { out(JSON.stringify(profile || {}, null, 2)); return; }
  if (!profile) { out(`Aún no tienes perfil. Créalo con:\n  team profile set alias="Ed" rol="líder técnico" detalle=breve\n(se guarda en ${PROFILE}, fuera de tus repos)`); return; }
  for (const k of Object.keys(PROFILE_FIELDS)) if (profile[k]) out(`${k.padEnd(8)} ${profile[k]}`);
  out(`\nArchivo: ${PROFILE}`);
}
function projectsCommand(args) {
  const [sub, target] = args;
  if (sub === 'scan') {
    if (!target) fail('Uso: projects scan <carpeta>');
    const base = path.resolve(target);
    if (!fs.existsSync(base)) fail(`No existe ${base}.`);
    const found = [base, ...fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(base, d.name))]
      .filter(d => fs.existsSync(path.join(d, '.claude', 'team.mjs')));
    const added = registerProjects(found);
    out(`✔ ${found.length} proyecto(s) encontrados, ${added.length} nuevo(s).`);
    added.forEach(a => out(`  ${a}`));
    return;
  }
  if (sub === 'remove') {
    if (!target) fail('Uso: projects remove <carpeta>');
    const list = loadProjects();
    const left = list.filter(x => !samePath(x, path.resolve(target)));
    if (left.length === list.length) fail(`${path.resolve(target)} no está registrado.`);
    saveProjects(left);
    out(`✔ Quitado del registro: ${path.resolve(target)} (sus archivos no se tocan).`);
    return;
  }
  if (sub) fail('Uso: projects | projects scan <carpeta> | projects remove <carpeta>');
  const list = loadProjects();
  if (!list.length) out('Sin proyectos registrados. Detéctalos con: team projects scan <carpeta>');
  list.forEach(p => out(`${(fs.existsSync(p) ? copyVersion(p) : 'no existe').padEnd(12)} ${p}`));
}

// ---------- actualización de proyectos ----------
const TEAM_BLOCK_RE = /<!-- team:start -->[\s\S]*?<!-- team:end -->/;
// CHG-049: propuesta determinista; el token identifica exactamente el estado y el diff revisados.
function compatibilityPreview() {
  const files = [], references = [], warnings = [];
  const openspec = fs.existsSync(path.join(ROOT, 'openspec')) && fs.statSync(path.join(ROOT, 'openspec')).isDirectory();
  for (const name of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) {
    const file = path.join(ROOT, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) throw new Error(`${name}: no se puede configurar un enlace o un destino que no sea archivo.`);
    const before = stat ? fs.readFileSync(file, 'utf8') : null;
    const text = before ?? '';
    const starts = text.split('<!-- team:start -->').length - 1;
    const ends = text.split('<!-- team:end -->').length - 1;
    if (starts !== ends || starts > 1 || (starts && !TEAM_BLOCK_RE.test(text))) throw new Error(`${name}: bloque Team incompleto o duplicado; revísalo antes de configurar.`);
    const external = text.replace(TEAM_BLOCK_RE, block => block.replace(/[^\n]/g, ''));
    external.split(/\r?\n/).forEach((line, index) => {
      if (/openspec/i.test(line)) references.push({ file: name, line: index + 1, text: line });
    });
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const block = CLAUDE_BLOCK.replace(/\n/g, eol);
    const after = starts ? text.replace(TEAM_BLOCK_RE, () => block) : text + (text && !text.endsWith('\n') ? eol : '') + (text ? eol : '') + block + eol;
    files.push({ file: name, before, after, diff: lessonDiff(text.replace(/\r\n/g, '\n'), after.replace(/\r\n/g, '\n')) });
  }
  if (references.length) warnings.push('Hay referencias externas a OpenSpec. Se conservarán: revisa si ordenan iniciar su flujo automáticamente. Aplicar el bloque Team no resuelve esas posibles contradicciones.');
  const data = { openspec, detected: openspec || references.length > 0, references, warnings, configured: files.every(f => f.before === f.after), files };
  return { ...data, token: crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex') };
}
function compatibilityCommand(args) {
  const action = args[0]?.startsWith('--') ? 'status' : args[0] || 'status';
  const pos = args.indexOf('--proposal');
  if (!['status', 'preview', 'accept'].includes(action) || args.some((a, i) => a !== action && a !== '--json' && a !== '--proposal' && i !== pos + 1))
    fail('Uso: team compatibility [status|preview|accept --proposal TOKEN] [--json]');
  try {
    const p = compatibilityPreview();
    if (action === 'accept') {
      if (pos < 0 || !/^[a-f0-9]{64}$/.test(args[pos + 1] || '') || args[pos + 1] !== p.token) throw new Error('La configuración cambió o falta la propuesta revisada. Vuelve a revisar configuración antes de aplicar.');
      const changes = p.files.filter(f => f.before !== f.after);
      if (changes.length && !listChanges().some(c => c.state === 'En desarrollo')) throw new Error('Se necesita un CHG En desarrollo antes de editar instrucciones fuera de docs/.');
      // Verificar todos los archivos antes de la primera escritura. Revertir si falla una escritura posterior.
      const written = [];
      try {
        for (const f of changes) {
          writeLessonFile(path.join(ROOT, f.file), f.after);
          written.push(f);
        }
      } catch (e) {
        for (const f of written.reverse()) {
          if (f.before === null) fs.unlinkSync(path.join(ROOT, f.file));
          else writeLessonFile(path.join(ROOT, f.file), f.before);
        }
        throw e;
      }
      const result = { ...compatibilityPreview(), applied: changes.map(f => f.file) };
      out(args.includes('--json') ? JSON.stringify(result) : `✔ Compatibilidad configurada. ${changes.length} archivo(s).${result.warnings.length ? '\n⚠ ' + result.warnings.join('\n⚠ ') : ''}`);
    } else if (args.includes('--json')) out(JSON.stringify(p));
    else {
      out(`Team: ${p.configured ? 'configurado como ruta predeterminada' : 'configuración pendiente'} · OpenSpec: ${p.detected ? 'detectado' : 'no detectado'}`);
      p.warnings.forEach(w => out('⚠ ' + w));
      if (action === 'preview') {
        p.files.filter(f => f.diff).forEach(f => out(`\n${f.file}\n${f.diff}`));
        out(`\nPara aplicar esta propuesta: team compatibility accept --proposal ${p.token}`);
      }
    }
  } catch (e) { fail(e.message); }
}
const sameText = (a, b) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
function copyVersion(root) {
  const f = path.join(root, '.claude', 'team.mjs');
  if (!fs.existsSync(f)) return 'sin instalar';
  return (/^const VERSION = '([^']+)'/m.exec(fs.readFileSync(f, 'utf8')) || [])[1] || 'sin versión';
}
function compareVersions(a, b) {
  const num = v => /^\d/.test(v) ? v.split('.').map(Number) : [0];
  const x = num(a), y = num(b);
  for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
function isGlobalCli(root) { return !samePath(path.resolve(SELF), path.resolve(root, '.claude', 'team.mjs')); }
// Calcula los cambios sin escribir nada.
function projectChanges(root) {
  const changes = [], warnings = [];
  const tool = (src, relDest) => {
    if (!fs.existsSync(src)) return;
    const content = fs.readFileSync(src, 'utf8');
    const dest = path.join(root, relDest);
    if (!fs.existsSync(dest) || !sameText(fs.readFileSync(dest, 'utf8'), content)) changes.push({ rel: relDest, content });
  };
  tool(SELF, '.claude/team.mjs');
  tool(path.join(path.dirname(SELF), 'team-guard.mjs'), '.claude/hooks/team-guard.mjs');
  const beatSrc = path.join(path.dirname(SELF), 'team-beat.mjs');
  if (fs.existsSync(beatSrc)) tool(beatSrc, '.claude/hooks/team-beat.mjs');
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) {
    const file = path.join(root, f);
    if (!fs.existsSync(file)) continue;
    const cur = fs.readFileSync(file, 'utf8');
    if (!TEAM_BLOCK_RE.test(cur)) continue;
    const block = cur.includes('\r\n') ? CLAUDE_BLOCK.replace(/\n/g, '\r\n') : CLAUDE_BLOCK;
    const next = cur.replace(TEAM_BLOCK_RE, () => block);
    if (!sameText(cur, next)) changes.push({ rel: f, content: next });
  }
  const sfile = path.join(root, '.claude', 'settings.json');
  try {
    const settings = fs.existsSync(sfile) ? JSON.parse(fs.readFileSync(sfile, 'utf8')) : {};
    let touched = false;
    if (!JSON.stringify(settings.hooks?.PreToolUse || []).includes('team-guard.mjs')) {
      settings.hooks ??= {};
      settings.hooks.PreToolUse ??= [];
      settings.hooks.PreToolUse.push({ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/team-guard.mjs"' }] });
      touched = true;
    }
    if (fs.existsSync(path.join(path.dirname(SELF), 'team-beat.mjs')) && ensureBeatHooks(settings)) touched = true;
    if (touched) changes.push({ rel: '.claude/settings.json', content: JSON.stringify(settings, null, 2) + '\n' });
  } catch { warnings.push('.claude/settings.json no es JSON válido; no se revisó el hook.'); }
  return { changes, warnings };
}
// Calcula la migración de un proyecto sin escribir (lo ejecuta este mismo CLI dentro del proyecto).
function projectMigration(root) {
  if (!fs.existsSync(path.join(root, 'docs', 'backlog'))) return { migrated: [], plan: false };
  const r = spawnSync(process.execPath, [SELF, 'migrate', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' });
  try { return JSON.parse(r.stdout); } catch { return { migrated: [], plan: false }; }
}
function applyChanges(root, changes) {
  for (const c of changes) {
    const dest = path.join(root, c.rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, c.content);
  }
}
function changelogSince(from) {
  const file = path.join(path.dirname(SELF), '..', '..', '..', 'CHANGELOG.md');
  if (!fs.existsSync(file)) return '';
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return text.split(/^(?=## )/m).filter(s => {
    const v = (/^## .*\bv(\d+(?:\.\d+){0,2})\s*$/m.exec(s.split('\n')[0]) || [])[1];
    return v && compareVersions(v, VERSION) <= 0 && compareVersions(v, from) > 0;
  }).join('').trim();
}
// CHG-058: la subsección «Qué cambia en tus reglas» de las notas: cambia cómo se aprueba, se edita o se cierra.
function ruleChanges(notes) {
  return [...String(notes || '').matchAll(/^### Qué cambia en tus reglas\s*\n([\s\S]*?)(?=^##|(?![\s\S]))/gm)].map(m => m[1].trim()).filter(Boolean).join('\n');
}
function confirm(question) {
  if (!process.stdin.isTTY) return false;
  process.stdout.write(`${question} [s/N] `);
  const buf = Buffer.alloc(16);
  const n = fs.readSync(0, buf, 0, 16, null);
  return /^s/i.test(buf.toString('utf8', 0, n).trim());
}
function update(args) {
  const all = args.includes('--all'), yes = args.includes('--yes'), dry = args.includes('--dry-run');
  if (!isGlobalCli(ROOT)) fail('Esta es la copia del proyecto. Actualiza con el comando global: team update');
  let roots;
  if (all) {
    roots = loadProjects();
    if (!roots.length) fail('Sin proyectos registrados. Detéctalos con: team projects scan <carpeta>');
  } else {
    if (!fs.existsSync(path.join(ROOT, '.claude', 'team.mjs'))) fail('Este repo no usa el equipo. Para instalarlo: team init');
    roots = [ROOT];
  }
  const pending = [];
  let lowest = VERSION;
  for (const root of roots) {
    if (!fs.existsSync(root)) { out(`⚠ ${root}: la carpeta no existe; se omite (quítala con: team projects remove "${root}").`); continue; }
    const from = copyVersion(root);
    if (from === 'sin instalar') { out(`⚠ ${root}: no tiene el equipo instalado; se omite.`); continue; }
    if (compareVersions(from, VERSION) > 0) { out(`⚠ ${root}: tiene ${from}, más nueva que ${VERSION}; se omite.`); continue; }
    const { changes, warnings } = projectChanges(root);
    warnings.forEach(w => out(`⚠ ${root}: ${w}`));
    // CHG-059: los cambios abiertos con numeración antigua pasan al ID nuevo (y la tabla sale de TEAM_PLAN.md).
    const migration = projectMigration(root);
    if (!changes.length && !migration.migrated.length && !migration.plan) { out(`✔ ${root}: al día (${from}).`); continue; }
    out(changes.length ? `↑ ${root}: ${from} → ${VERSION}` : `↑ ${root}: ${from} (solo migración de cambios)`);
    changes.forEach(c => out(`    ${c.rel}`));
    migration.migrated.forEach(m => out(`    ${m.from} → ${m.to} (${m.folder}/)`));
    if (migration.plan) out('    docs/TEAM_PLAN.md (sin la tabla generada)');
    pending.push({ root, changes, migration });
    if (compareVersions(from, lowest) < 0) lowest = from;
  }
  if (!pending.length) { out('Nada que actualizar.'); return; }
  const notes = changelogSince(lowest);
  if (notes) out(`\nNovedades:\n${notes}`);
  // Un cambio de reglas no se aplica en silencio: se muestra aparte y lo acepta la persona.
  const rules = ruleChanges(notes);
  if (rules) out(`\n⚠ Qué cambia en tus reglas (cómo se aprueba, se edita y se cierra en ${pending.length === 1 ? 'el proyecto' : 'cada proyecto'}):\n${rules}`);
  if (dry) { out('\n(dry-run: no se modificó nada)'); return; }
  if (rules && yes && !args.includes('--accept-rules')) {
    out('\nNo se modificó nada: esta versión cambia tus reglas. Si estás de acuerdo con lo de arriba, repite con --yes --accept-rules (es una decisión de la persona, no del agente).');
    process.exit(1);
  }
  if (!yes && !confirm(`\n¿Actualizar ${pending.length} proyecto(s)${rules ? ' aceptando los cambios de reglas' : ''}?`)) {
    out(process.stdin.isTTY ? 'Cancelado; no se modificó nada.' : '\nNo se modificó nada. Para aplicarlo sin preguntar, repite con --yes.');
    return;
  }
  pending.forEach(p => {
    applyChanges(p.root, p.changes);
    if (p.migration.migrated.length || p.migration.plan) {
      const r = spawnSync(process.execPath, [SELF, 'migrate'], { cwd: p.root, encoding: 'utf8' });
      if (r.status !== 0) out(`⚠ ${p.root}: la migración falló: ${(r.stderr || r.stdout).trim()}`);
      else out(`✔ ${p.root}: ${p.migration.migrated.length} cambio(s) abierto(s) migrado(s); los cerrados no cambian.`);
    }
  });
  out(`✔ ${pending.length} proyecto(s) actualizados. No se hizo ningún commit: revisa y confirma en cada repo.`);
}
function outdatedWarning() {
  if (!isGlobalCli(ROOT)) return;
  const v = copyVersion(ROOT);
  if (v !== 'sin instalar' && compareVersions(v, VERSION) < 0) out(`\n⚠ Este repo usa la versión ${v} del equipo y hay ${VERSION}. Actualízalo con: team update`);
}

// ---------- migración a IDs sin numeración compartida (CHG-059) ----------
// Solo los cambios abiertos (to-do/, in-progress/) con ID legado. Los cerrados y archivados no se tocan.
// El ID nuevo es determinista (fecha de creación + hash del nombre de carpeta): dos ramas que migran
// por separado producen el mismo renombre, y git las integra sin duplicar. Repetirla no cambia nada.
function changesMigration() {
  const list = listChanges();
  const taken = new Set(list.map(c => c.id));
  const items = [];
  for (const c of list.filter(x => x.legacy && ['to-do', 'in-progress'].includes(x.folder))) {
    let id = migratedId(c.name, c.created, c.title), salt = 0;
    while (taken.has(id)) id = migratedId(`${c.name}#${++salt}`, c.created, c.title);
    taken.add(id);
    const name = id;
    items.push({ from: c.id, to: id, folder: c.folder, fromDir: rel(c.dir), toDir: rel(path.join(BK, c.folder, name)), change: c });
  }
  const planFile = path.join(DOCS, 'TEAM_PLAN.md');
  const plan = fs.existsSync(planFile) ? planWithoutTable(fs.readFileSync(planFile, 'utf8')) : null;
  return { items, plan };
}
function migratedText(text, from, to) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let t = text.replace(new RegExp(`^# ${from}(\\s*·)`, 'm'), `# ${to}$1`);
  t = t.replace(new RegExp(`("change"\\s*:\\s*")${from}(")`, 'g'), `$1${to}$2`);
  if (!/^\*\*ID anterior:\*\*/m.test(t)) {
    const anchor = /^\*\*Creado:\*\*.*$/m.exec(t) || /^\*\*Estado:\*\*.*$/m.exec(t);
    const at = anchor.index + anchor[0].length;
    t = t.slice(0, at) + `${eol}**ID anterior:** ${from}` + t.slice(at);
  }
  return t.replace(/\s*$/, '') + `${eol}- ${today()} — Migrado de ${from} a ${to} (team migrate): ID sin numeración compartida${eol}`;
}
function migrateChangesCommand(args) {
  needInit();
  const dry = args.includes('--dry-run'), json = args.includes('--json');
  const { items, plan } = changesMigration();
  const summary = { migrated: items.map(i => ({ from: i.from, to: i.to, folder: i.folder, fromDir: i.fromDir, toDir: i.toDir })), plan: plan !== null, dryRun: dry };
  if (!dry) {
    for (const i of items) {
      const c = i.change, dest = path.join(ROOT, i.toDir);
      if (fs.existsSync(dest)) fail(`Ya existe ${i.toDir}; revisa si otra rama ya migró ${i.from}.`);
      let moved = false;
      if (isGit()) { try { execSync(`git mv "${c.dir}" "${dest}"`, { cwd: ROOT, stdio: 'pipe' }); moved = true; } catch { /* no versionado aún */ } }
      if (!moved) fs.renameSync(c.dir, dest);
      fs.writeFileSync(path.join(dest, 'CHANGE.md'), migratedText(c.text, i.from, i.to));
    }
    if (plan !== null) fs.writeFileSync(path.join(DOCS, 'TEAM_PLAN.md'), plan);
  }
  if (json) { out(JSON.stringify(summary)); return; }
  if (!items.length && plan === null) { out('✔ Nada que migrar: los cambios abiertos ya usan IDs sin numeración compartida.'); return; }
  const verb = dry ? 'Se migraría' : 'Migrado';
  items.forEach(i => out(`${dry ? '→' : '✔'} ${verb} ${i.from} → ${i.to}  (${i.toDir})`));
  if (plan !== null) out(`${dry ? '→' : '✔'} docs/TEAM_PLAN.md: ${dry ? 'se quitaría' : 'se quitó'} la tabla generada; el resto queda igual.`);
  out(dry ? '\n(dry-run: no se modificó nada)' : `\nLos cerrados y archivados no cambian. Los ID anteriores siguen sirviendo como alias (team show ${items[0]?.from || 'CHG-NNN'}).`);
}

// ---------- configuración del loop (.claude/team.json) ----------
const CONFIG_FILE = path.join(ROOT, '.claude', 'team.json');
const DEFAULT_CONFIG = {
  _info: 'Configuración de "team loop" y "team critique". Solo la edita el usuario.',
  agent: ['claude', '-p', '--permission-mode', 'acceptEdits'],
  testCommand: '',
  batch: 3,
  maxTries: 3,
  maxDiffLines: { S: 300, M: 1000 },
  skillPrefix: '/',
  _ejemplos: {
    claude: ['claude', '-p', '--permission-mode', 'acceptEdits'],
    codex: ['codex', 'exec', '--full-auto', '{prompt}'],
    gemini: ['gemini', '--approval-mode', 'auto_edit', '-p', '{prompt}'],
    nota: 'Para Codex usa skillPrefix "$"; para Gemini "" (texto). Verifica los flags con --help de tu versión.',
  },
};
function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return { ...DEFAULT_CONFIG };
  try { return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; }
  catch { fail('.claude/team.json no es JSON válido.'); }
}

// ---------- utilidades git / agente ----------
function git(argv, opts = {}) {
  const r = spawnSync('git', argv, { cwd: ROOT, encoding: 'utf8', ...opts });
  if (r.status !== 0 && !opts.allowFail) fail(`git ${argv.join(' ')}: ${(r.stderr || '').trim()}`);
  return opts.raw ? (r.stdout || '') : (r.stdout || '').trim();
}
function changedFiles() {
  git(['add', '-A']);
  const names = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  const lines = git(['diff', '--cached', '--numstat']).split('\n').filter(Boolean)
    .reduce((s, l) => { const [a, d] = l.split('\t'); return s + (+a || 0) + (+d || 0); }, 0);
  return { names, lines };
}
// ---------- ejecuciones (CHG-052): registro local con PID y latido; el estado se deriva al leer ----------
const RUNS = path.join(ROOT, '.agent-team', 'runs');
const BEAT_MS = Math.max(50, +process.env.TEAM_BEAT_MS || 15000);
let RUN = null;
function appendRun(file, event) { fs.appendFileSync(file, JSON.stringify({ v: 1, source: 'proceso', at: new Date().toISOString(), ...event }) + '\n'); }
// Registra una ejecución que lanza Team. Nunca guarda prompts, salidas ni argumentos: solo el nombre del ejecutable.
function startRun(kind, change, cfg) {
  if (RUN) return RUN;
  fs.mkdirSync(RUNS, { recursive: true });
  const ignore = path.join(ROOT, '.agent-team', '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const id = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${kind}-${crypto.randomBytes(3).toString('hex')}`;
  const file = path.join(RUNS, `${id}.jsonl`);
  const tool = cfg ? executorName(cfg) : 'agente';
  appendRun(file, { type: 'start', run: id, kind, change: change || null, pid: process.pid, host: os.hostname(), tool });
  // El agente corre con spawnSync y bloquea este proceso: el latido lo escribe un proceso aparte que vigila este PID.
  const beat = spawn(process.execPath, [SELF, '__beat', file, String(process.pid)], { stdio: 'ignore', windowsHide: true, env: { ...process.env, TEAM_BEAT_MS: String(BEAT_MS) } });
  beat.unref();
  RUN = { id, file, beat, ended: false };
  process.on('exit', code => endRun(code));
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { endRun(130, 'detenida'); process.exit(130); });
  return RUN;
}
function progressRun(message) { if (RUN && !RUN.ended) appendRun(RUN.file, { type: 'progress', message }); }
function endRun(exit, result) {
  if (!RUN || RUN.ended) return;
  RUN.ended = true;
  try { appendRun(RUN.file, { type: 'end', exit: exit ?? 0, result: result || (exit ? 'fallida' : 'terminada') }); } catch { /* sin registro */ }
  try { RUN.beat.kill(); } catch { /* ya terminó */ }
}
function beatLoop(file, pid) {
  const alive = () => { try { process.kill(+pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const tick = () => {
    if (!alive()) process.exit(0);
    try { appendRun(file, { type: 'beat' }); } catch { process.exit(0); }
  };
  tick();
  setInterval(tick, BEAT_MS);
}
// Estado real de una ejecución, calculado con sus eventos y el proceso, nunca leído de un campo «en curso».
function runState(events, now = Date.now(), host = os.hostname(), alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }) {
  const start = events.find(e => e.type === 'start');
  if (!start) return { state: 'Desconocida', detail: 'sin inicio registrado' };
  const end = events.findLast(e => e.type === 'end');
  const last = events.findLast(e => e.type === 'beat' || e.type === 'start' || e.type === 'progress');
  const age = now - Date.parse(last.at);
  if (end) return { state: end.exit === 0 ? 'Terminada' : 'Fallida', exit: end.exit, result: end.result, age };
  if (start.host === host) {
    if (!alive(start.pid)) return { state: 'Interrumpida', detail: 'el proceso terminó sin cerrar', age };
    return age > 120000 ? { state: 'Sin señal', age } : { state: 'En ejecución', age };
  }
  return age > 120000 ? { state: 'Desconocida', detail: 'sin latido', age } : { state: 'En ejecución', detail: 'otro equipo', age };
}
// CHG-053: sesiones de agentes (latido del arnés o reporte del propio agente).
const SESSIONS = path.join(ROOT, '.agent-team', 'sessions');
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function sessionState(events, now = Date.now(), host = os.hostname(), alive = pidAlive) {
  const lastEvent = events.at(-1);
  if (!lastEvent) return { state: 'Desconocida', detail: 'sin eventos' };
  const age = now - Date.parse(lastEvent.at);
  const pid = events.findLast(e => e.pid)?.pid || null;
  const sameHost = (events.find(e => e.host)?.host || host) === host;
  if (lastEvent.type === 'end') return { state: 'Cerrada', age };
  // Con PID comprobable (arnés en el mismo equipo), un proceso muerto sin cierre es Interrumpida.
  if (pid && sameHost && !alive(pid)) return { state: 'Interrumpida', detail: 'el proceso terminó sin cerrar', age };
  if (lastEvent.type === 'idle') return { state: 'Esperando tu respuesta', age };
  if (!sameHost && age > 120000) return { state: 'Desconocida', detail: 'sin latido', age };
  return age > 120000 ? { state: 'Sin señal', age } : { state: 'Trabajando', age };
}
function readSessions() {
  if (!fs.existsSync(SESSIONS)) return [];
  return fs.readdirSync(SESSIONS).filter(f => f.endsWith('.jsonl')).map(f => {
    const events = fs.readFileSync(path.join(SESSIONS, f), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
    const first = events[0] || {};
    const end = events.findLast(e => e.type === 'end');
    return { run: first.session || f.replace(/\.jsonl$/, ''), kind: 'sesión', change: events.findLast(e => e.change)?.change || null, tool: first.tool || '', host: first.host || '', pid: events.findLast(e => e.pid)?.pid || null,
      startedAt: first.at || null, endedAt: end?.at || null, lastBeatAt: events.at(-1)?.at || null, progress: null, source: first.source === 'agente' ? 'agente' : 'arnés', ...sessionState(events) };
  });
}
// team beat: para herramientas sin hooks (Codex, Gemini, Cowork). Lo reporta el agente: no hay PID comprobable.
function beatCommand(args) {
  const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const state = opt('--state') || 'trabajando';
  const type = { trabajando: 'beat', esperando: 'idle', fin: 'end' }[state];
  if (!type) fail('Uso: beat [--tool nombre] [--state trabajando|esperando|fin] [--session ID]');
  const tool = (opt('--tool') || 'agente').replace(/[^\w .-]/g, '').slice(0, 40) || 'agente';
  let session = (opt('--session') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const nueva = !session;
  if (nueva) session = `agente-${crypto.randomUUID()}`;
  fs.mkdirSync(SESSIONS, { recursive: true });
  const ignore = path.join(ROOT, '.agent-team', '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const file = path.join(SESSIONS, `${session}.jsonl`);
  if (!nueva && !fs.existsSync(file)) fail(`No existe la sesión ${session}. Omite --session para crear una.`);
  const change = listChanges().find(c => c.state === 'En desarrollo')?.id || null;
  fs.appendFileSync(file, JSON.stringify({ v: 1, source: 'agente', type: nueva ? 'start' : type, session, tool, change, pid: null, host: os.hostname(), at: new Date().toISOString() }) + '\n');
  if (nueva && type !== 'beat') fs.appendFileSync(file, JSON.stringify({ v: 1, source: 'agente', type, session, tool, change, pid: null, host: os.hostname(), at: new Date().toISOString() }) + '\n');
  out(args.includes('--json') ? JSON.stringify({ session, state }) : `✔ Sesión ${session} · ${state}${nueva ? ` (usa --session ${session} en los próximos avisos)` : ''}`);
}
function readRuns() {
  return [...readProcessRuns(), ...readSessions()].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}
function readProcessRuns() {
  if (!fs.existsSync(RUNS)) return [];
  return fs.readdirSync(RUNS).filter(f => f.endsWith('.jsonl')).map(f => {
    const events = fs.readFileSync(path.join(RUNS, f), 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
    const start = events.find(e => e.type === 'start') || {};
    const progress = events.filter(e => e.type === 'progress').at(-1);
    const end = events.findLast(e => e.type === 'end');
    return { run: start.run || f.replace(/\.jsonl$/, ''), kind: start.kind || '?', change: start.change || null, tool: start.tool || '', host: start.host || '', pid: start.pid || null,
      startedAt: start.at || null, endedAt: end?.at || null, lastBeatAt: events.findLast(e => e.type === 'beat')?.at || null, progress: progress?.message || null, source: 'proceso', ...runState(events) };
  }).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}
function runsCommand(args) {
  const id = args.find(isChangeRef);
  const change = id ? find(id).id : null;
  const week = Date.now() - 7 * 864e5;
  const list = readRuns().filter(r => (!change || r.change === change) && (args.includes('--all') || ['En ejecución', 'Sin señal', 'Trabajando', 'Esperando tu respuesta'].includes(r.state) || Date.parse(r.lastBeatAt || r.startedAt) >= week));
  if (args.includes('--json')) { out(JSON.stringify({ runs: list, now: new Date().toISOString() })); return; }
  if (!list.length) { out(change ? `Sin ejecuciones de ${change}.` : 'Sin ejecuciones registradas.'); return; }
  const ago = ms => ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`;
  list.forEach(r => out(`${r.state.padEnd(13)} ${(r.kind === 'sesión' ? r.tool : r.kind).padEnd(11)} ${(r.change || '—').padEnd(8)} ${r.startedAt?.slice(0, 16).replace('T', ' ')}${r.progress ? ' · ' + r.progress : ''}${['En ejecución', 'Sin señal', 'Trabajando'].includes(r.state) ? ` · latido hace ${ago(r.age)}` : ''}${r.source !== 'proceso' ? ` · ${r.source === 'arnés' ? 'latido del arnés' : 'reportado por el agente'}` : ''}${r.exit !== undefined ? ` · código ${r.exit}` : ''}`));
}
// Etapa del flujo y decisión pendiente de la persona, separadas del estado del CHG y de sus ejecuciones.
function stageOf(c) {
  switch (c.state) {
    case 'Borrador': {
      const ready = c.level === 'XS' || !validate({ ...c, folder: 'to-do' }, { forApproval: true }).errors.length;
      return ready ? { stage: 'Aprobación', waitingFor: 'espera tu revisión' } : { stage: 'Especificación', waitingFor: null };
    }
    case 'Aprobado': return approvalOf(c).drift ? { stage: 'Aprobación', waitingFor: 'espera tu revisión' } : { stage: 'Implementación', waitingFor: null };
    case 'En desarrollo': return { stage: 'Implementación', waitingFor: null };
    case 'En verificación': return { stage: 'Verificación', waitingFor: 'espera tu cierre' };
    case 'Cerrado': return { stage: 'Cierre', waitingFor: null };
    default: return { stage: c.state, waitingFor: null };
  }
}

// ---------- línea del tiempo por cambio ----------
const TIMELINE_ROLES = {
  persona: ['Persona', 'Decide y aprueba'],
  team: ['Team', 'Coordina el cambio'],
  'product-manager': ['Producto', 'Define alcance y valor'],
  'ux-designer': ['UX', 'Diseña la experiencia'],
  'ui-designer': ['UI', 'Diseña la interfaz'],
  'ux-writer': ['Escritura', 'Define los textos'],
  'software-architect': ['Arquitectura', 'Diseña la solución técnica'],
  developer: ['Developer', 'Implementa'],
  'qa-tester': ['QA', 'Verifica'],
  'tech-writer': ['Documentación', 'Actualiza la documentación'],
  'security-reviewer': ['Seguridad', 'Revisa seguridad'],
  'performance-engineer': ['Rendimiento', 'Revisa rendimiento'],
};
const TIMELINE_SECTIONS = { '2': 'product-manager', '3.1': 'ux-designer', '3.2': 'ui-designer', '3.3': 'ux-writer', '4': 'software-architect', '5': 'qa-tester', '6': 'tech-writer', '7': 'developer', '8': 'developer' };
const TIMELINE_STAMP = new RegExp(`^${HISTORY_STAMP}$`);
const TIMELINE_FRESH = 120000;
const TIMELINE_RETENTION = 30 * 86400000;
const timelinePath = c => path.join(c.dir, 'TIMELINE.json');
const timelineRole = role => Object.hasOwn(TIMELINE_ROLES, canonicalRole(role || '')) ? canonicalRole(role) : 'team';
const timelineTime = stamp => typeof stamp === 'string' && TIMELINE_STAMP.test(stamp) && Number.isFinite(Date.parse(stamp))
  ? (stamp.length === 10 ? stamp : new Date(stamp).toISOString()) : null;
const timelineClock = stamp => stamp?.length > 10 ? Date.parse(stamp) : NaN;
const timelineAtom = value => typeof value === 'string' && /^[\w:.-]{1,100}$/.test(value) ? value : null;

function timelineBlock(lane, kind, label, options = {}) {
  const { key = label, state = 'Terminada', start, end, session = null, tool = null, source = 'comprobado', deliverables = [] } = options;
  const from = timelineTime(start), to = timelineTime(end);
  const elapsed = timelineClock(to) - timelineClock(from);
  const id = crypto.createHash('sha256').update(JSON.stringify([lane, kind, key, from, session])).digest('hex').slice(0, 24);
  return { id, lane, kind, label, state, start: from, end: to, ms: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null, session, tool, source, deliverables };
}

function timelineLogs(dir) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return names.filter(entry => entry.isFile() && entry.name.endsWith('.jsonl')).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(dir, entry.name);
    try {
      const raw = fs.readFileSync(file, 'utf8');
      let complete = true;
      const events = raw.split(/\r?\n/).filter(line => line.trim()).flatMap(line => {
        try {
          const event = JSON.parse(line);
          if (!timelineTime(event?.at) || ![1, 2].includes(event.v)) throw new Error();
          return [event];
        } catch { complete = false; return []; }
      }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return [{ file, raw, events, complete }];
    } catch { return []; }
  });
}

function timelineSession(log, now) {
  const { events } = log;
  const first = events[0], last = events.at(-1);
  const contributions = new Map();
  if (!first) return contributions;
  const session = timelineAtom(first.session) || path.basename(log.file, '.jsonl');
  const tool = first.source === 'agente' ? String(first.tool || '').replace(/[^\w .-]/g, '').slice(0, 40) || null : timelineAtom(first.tool);
  const ended = last.type === 'end';
  const hasSignal = now - Date.parse(last.at) <= TIMELINE_FRESH;
  const add = (change, block) => {
    if (!change) return;
    if (!contributions.has(change)) contributions.set(change, []);
    contributions.get(change).push(block);
  };
  let nextSection = null;
  const association = new Map();
  for (const event of [...events].reverse()) {
    if (event.type === 'section' && event.change) nextSection = event;
    else if (!event.change && ['role', 'subagent'].includes(event.type) && nextSection) association.set(event, nextSection);
  }
  const subagents = new Map(), spans = new Map();
  let section = null, focus = null;
  const flush = () => {
    if (!section) return;
    add(section.change, timelineBlock(section.lane, 'seccion', `§${section.number}`, {
      start: section.start, end: section.end, session, tool, source: 'deducido', deliverables: [`§${section.number}`],
    }));
    section = null;
  };
  for (const event of events) {
    const inferred = association.get(event);
    const data = event.data || {};
    const subagentId = timelineAtom(data.id);
    const started = event.type === 'subagent' && data.phase === 'end' && subagentId ? subagents.get(subagentId) : null;
    const change = started?.change || event.change || inferred?.change;
    if (!change) continue;
    const span = spans.get(change);
    spans.delete(change);
    spans.set(change, { start: span?.start || event.at, last: event.at, lastType: event.type });
    if (event.type === 'section' && /^\d+(?:\.\d+)?$/.test(data.section)) {
      focus = { change, lane: timelineRole(data.role) };
      if (section?.change === change && section.number === data.section && section.lane === focus.lane) section.end = event.at;
      else {
        flush();
        section = { ...focus, number: data.section, start: event.at, end: event.at };
      }
      continue;
    }
    if (event.v === 2) flush();
    if (event.type === 'role' && timelineAtom(data.role)) {
      add(change, timelineBlock(timelineRole(data.role), 'consulta', data.role, {
        start: event.at, end: event.at, session, tool, source: inferred ? 'deducido' : 'comprobado',
      }));
    }
    if (event.type !== 'subagent') continue;
    const role = inferred ? timelineRole(inferred.data?.role) : focus?.change === change ? focus.lane : 'team';
    const item = { change, role, key: subagentId || event.at, label: timelineAtom(data.kind) || 'Subagente',
      start: event.at, source: inferred || role !== 'team' ? 'deducido' : 'comprobado' };
    if (data.phase === 'start') subagents.set(item.key, item);
    if (data.phase === 'end') {
      const block = started || item;
      add(change, timelineBlock(block.role, 'subagente', block.label, {
        key: block.key, start: started?.start, end: event.at, session, tool, source: block.source,
      }));
      if (started) subagents.delete(subagentId);
    }
  }
  flush();
  for (const item of subagents.values()) {
    add(item.change, timelineBlock(item.role, 'subagente', item.label, {
      key: item.key, start: item.start, state: !ended && hasSignal ? 'En curso' : 'Sin señal', session, tool, source: item.source,
    }));
  }
  const currentChange = [...spans.keys()].at(-1);
  for (const [change, span] of spans) {
    const end = span.lastType === 'end' ? span.last : ended && change === currentChange ? last.at : null;
    const active = change === currentChange && !ended && hasSignal;
    add(change, timelineBlock('team', 'sesion', 'Sesión', {
      start: span.start, end, session, tool, state: end ? 'Terminada' : active ? (last.type === 'idle' ? 'Espera' : 'En curso') : 'Sin señal',
      source: first.source === 'agente' ? 'reportado' : 'comprobado',
    }));
  }
  return contributions;
}

function timelineActivity(c, active, now) {
  let events = [];
  try { events = activityEvents(c.text); } catch { /* la cronología restante sigue disponible */ }
  const tasks = activityView({ ...c, text: c.text.replace(/<!-- team:activity:[A-Za-z0-9+/=]+ -->/g, '') }).tasks;
  const blocks = [];
  for (const task of tasks) {
    const reports = events.filter(event => event.type === 'report' && event.task === task.id && timelineTime(event.at));
    if (!reports.length) {
      blocks.push(timelineBlock(timelineRole(task.role), 'tarea', `${task.id} · ${task.title}`, {
        key: task.id, state: task.done ? 'Terminada' : 'Pendiente', deliverables: [`§7 ${task.id}`],
      }));
      continue;
    }
    const attempts = new Map();
    for (const report of reports.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      const previous = attempts.get(report.session);
      const actor = events.find(event => event.type === 'session' && event.session === report.session);
      const running = report.state === 'En curso';
      const attempt = { start: previous?.start || report.at, actor, report };
      if (running) attempts.set(report.session, attempt);
      else {
        attempts.delete(report.session);
        blocks.push(timelineTaskBlock(task, attempt, report.at, report.state, c.id));
      }
    }
    for (const attempt of attempts.values()) {
      const signal = active.some(block => block.kind === 'sesion' && block.session === attempt.report.session && block.state === 'En curso');
      const fresh = now - Date.parse(attempt.report.at) <= TIMELINE_FRESH;
      blocks.push(timelineTaskBlock(task, attempt, null, fresh || signal ? 'En curso' : 'Sin señal', c.id));
    }
  }
  return blocks;
}

function timelineTaskBlock(task, { start, actor, report }, end, state, change) {
  return timelineBlock(timelineRole(actor?.role || task.role), 'tarea', `${task.id} · ${task.title}`, {
    key: task.id, start, end, state, session: timelineAtom(report.session),
    tool: String(actor?.tool || '').replace(/[^\w .-]/g, '').slice(0, 40) || null,
    source: 'reportado', deliverables: [`§7 ${task.id}`, `${change} §8`],
  });
}

function timelineHistory(c) {
  const history = [], decisions = [];
  const lines = (sectionBody(c.text, 9) || '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith('- ')) continue;
    const text = line.slice(2).trim();
    const prefix = HISTORY_ENTRY.exec(text);
    const detail = prefix ? text.slice(prefix[0].length) : text;
    if (/^Decisi[óo]n:|^→/.test(detail) || /→\s*decisi[óo]n\b/i.test(detail)) decisions.push(detail);
    if (!prefix) continue;
    const at = timelineTime(prefix[0].split(' — ')[0]);
    const gate = /Compuerta\s+([123])/.exec(detail);
    const phase = /^Creado\b/.test(detail) ? 'Especificación'
      : /^Aprobado\b/.test(detail) ? 'Aprobación'
      : /^(Movido a in-progress\/|Reabierto:|Implementación iniciada)/.test(detail) ? 'Implementación'
      : /^Implementación terminada/.test(detail) ? 'Verificación'
      : /^Cerrado\b/.test(detail) ? 'Cierre' : null;
    if (phase || gate) history.push({ at, phase, gate: gate?.[1] || (/^Cerrado\b/.test(detail) ? '3' : null) });
  }
  return { history, decisions };
}

function timelineStages(c, history) {
  const stages = [];
  const { stage, waitingFor } = stageOf(c);
  for (const entry of history.filter(item => item.phase)) {
    if (stages.at(-1)?.stage === entry.phase) continue;
    if (stages.length) stages.at(-1).end = entry.at;
    stages.push({ stage: entry.phase, start: entry.at, end: null, waitingFor: null });
  }
  if (stages.at(-1)?.stage !== stage) stages.push({ stage, start: null, end: null, waitingFor });
  else stages.at(-1).waitingFor = waitingFor;
  return stages;
}

function timelineCommits(c) {
  const refs = [...new Set([c.id, stableId(c)])].map(id => `--grep=${id}`);
  const matches = spawnSync('git', ['log', '--all', '--fixed-strings', ...refs, '--format=%h %cI'], {
    cwd: ROOT, encoding: 'utf8', timeout: 4000, windowsHide: true,
  });
  if (matches.status !== 0) return [];
  return matches.stdout.split(/\r?\n/).flatMap(line => {
    const [hash, stamp] = line.split(' ');
    if (!/^[a-f0-9]{7,40}$/.test(hash) || !Number.isFinite(Date.parse(stamp))) return [];
    const at = new Date(stamp).toISOString();
    return [timelineBlock('developer', 'commit', `Commit ${hash}`, { start: at, end: at, deliverables: [hash] })];
  });
}

function timelineRecords(c, logs, now) {
  const { history, decisions } = timelineHistory(c);
  const stages = timelineStages(c, history);
  const ids = new Set([c.id, stableId(c)]);
  const sessions = logs.flatMap(log => [...timelineSession(log, now)].flatMap(([id, blocks]) => ids.has(id) ? blocks : []));
  const blocks = [...sessions, ...timelineActivity(c, sessions, now), ...timelineCommits(c)];
  for (const log of timelineLogs(RUNS)) {
    const start = log.events.find(event => event.type === 'start');
    if (!ids.has(start?.change)) continue;
    const end = log.events.findLast(event => event.type === 'end');
    const last = log.events.at(-1);
    blocks.push(timelineBlock('team', 'cli', timelineAtom(start.kind) || 'Ejecución', {
      key: timelineAtom(start.run), start: start.at, end: end?.at, session: timelineAtom(start.run), tool: timelineAtom(start.tool),
      state: end ? (end.exit === 0 ? 'Terminada' : 'Fallida') : now - Date.parse(last.at) > TIMELINE_FRESH ? 'Sin señal' : runState(log.events, now).state,
    }));
  }
  for (const entry of history) {
    if (entry.gate) blocks.push(timelineBlock('persona', 'compuerta', `Compuerta ${entry.gate}`, { start: entry.at, end: entry.at, deliverables: ['§9'] }));
  }
  const waitingFor = stages.at(-1).waitingFor;
  if (waitingFor) blocks.push(timelineBlock('persona', 'compuerta', `Compuerta ${waitingFor.includes('cierre') ? 3 : 2}`, { state: 'Espera' }));
  const tests = testsOf(c);
  if (tests?.at) blocks.push(timelineBlock('team', 'cli', 'Pruebas', {
    start: tests.at, end: tests.at, state: testsGreen(tests) ? 'Terminada' : tests.skipped || tests.none ? 'Omitida' : 'Fallida', deliverables: ['§8'],
  }));
  const handoff = handoffOf(c);
  if (handoff?.at) blocks.push(timelineBlock('team', 'cli', 'Relevo', { start: handoff.at, end: handoff.at, deliverables: ['§8'] }));
  const notes = (sectionBody(c.text, 8) || '').replace(/<!--[\s\S]*?-->/g, '');
  for (const note of notes.matchAll(new RegExp(`^- (${HISTORY_STAMP}) — (Relevo \\(|verify: |close: )([^\\r\\n]*)`, 'gm'))) {
    const [, at, verb, detail] = note;
    const isHandoff = verb === 'Relevo (';
    if (timelineTime(at) === timelineTime(isHandoff ? handoff?.at : tests?.at)) continue;
    const state = isHandoff || /^Pruebas en verde/.test(detail) ? 'Terminada' :
      /^Pruebas en rojo/.test(detail) ? 'Fallida' : 'Omitida';
    blocks.push(timelineBlock('team', 'cli', isHandoff ? 'Relevo' : 'Pruebas', { start: at, end: at, state, deliverables: ['§8'] }));
  }
  return { blocks, stages, decisions, sessions, history };
}

function timelineElapsed(blocks) {
  const spans = blocks.filter(block => block.ms !== null).map(block => [Date.parse(block.start), Date.parse(block.end)]).sort((a, b) => a[0] - b[0]);
  if (!spans.length) return null;
  let elapsed = 0, cursor = -Infinity;
  for (const [start, end] of spans) {
    elapsed += Math.max(0, end - Math.max(start, cursor));
    cursor = Math.max(cursor, end);
  }
  return elapsed;
}

function timelineLanes(c, blocks) {
  return Object.entries(TIMELINE_ROLES).flatMap(([id, [label, responsibility]]) => {
    const contributions = blocks.filter(block => block.lane === id);
    if (['security-reviewer', 'performance-engineer'].includes(id) && !contributions.length) return [];
    const number = Object.keys(TIMELINE_SECTIONS).find(section => TIMELINE_SECTIONS[section] === id);
    const body = number && (/^\d+$/.test(number) ? sectionBody(c.text, +number) :
      (sectionBody(c.text, 3) || '').split(/^### /m).find(part => part.startsWith(`${number} `)));
    const reason = body && /^\s*(?:- )?No aplica\s*[—:–-]\s*(.+)$/im.exec(body)?.[1]?.trim();
    const participation = contributions.length ? 'participa' : reason ? 'no aplica' : 'sin registro';
    return [{ id, label, responsibility, participation, reason: reason || null, ms: timelineElapsed(contributions) }];
  });
}

function timelineLinks(blocks) {
  const work = blocks.filter(block => ['seccion', 'tarea', 'compuerta'].includes(block.kind) && Number.isFinite(timelineClock(block.start)));
  return work.flatMap((block, index) => {
    const next = work[index + 1];
    return next && next.lane !== block.lane && timelineClock(next.start) > timelineClock(block.end)
      ? [{ from: block.id, to: next.id, at: next.start }] : [];
  });
}

function timelineAlerts(c, blocks, history) {
  const alerts = [];
  const start = history.find(entry => entry.phase === 'Implementación')?.at;
  for (const block of blocks) {
    if (block.kind === 'commit' && timelineClock(block.start) < timelineClock(start)) {
      alerts.push({ code: 'before-start', label: 'Commit anterior al inicio', block: block.id });
    }
    if (block.kind === 'tarea' && block.source === 'reportado' && block.state === 'Terminada' && block.ms === 0) {
      alerts.push({ code: 'zero-duration', label: 'Reporte con inicio y fin a la misma hora', block: block.id });
    }
  }
  if (['En verificación', 'Cerrado'].includes(c.state) && blocks.some(block => block.kind === 'tarea' && block.lane === 'qa-tester')
    && !blocks.some(block => block.kind === 'tarea' && block.lane === 'qa-tester' && block.source === 'reportado')) {
    alerts.push({ code: 'qa-without-report', label: 'QA sin reporte', lane: 'qa-tester' });
  }
  return alerts;
}

function timelineSnapshot(c) {
  const file = timelinePath(c);
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data?.version !== 1 || data.change !== c.id || !Array.isArray(data.blocks)) return null;
    if (data.blocks.some(block => !block || !Object.hasOwn(TIMELINE_ROLES, block.lane) ||
      !/^[a-f0-9]{24}$/.test(block.id) || typeof block.label !== 'string' ||
      (block.start !== null && !timelineTime(block.start)) || (block.end !== null && !timelineTime(block.end)) ||
      (block.ms !== null && !(Number.isFinite(block.ms) && block.ms >= 0)))) return null;
    return data;
  } catch { return null; }
}

function timelineView(c, { all, logs = timelineLogs(SESSIONS), now = Date.now() } = {}) {
  const { blocks, stages, decisions, sessions, history } = timelineRecords(c, logs, now);
  const snapshot = timelineSnapshot(c);
  const taskLabels = new Set(blocks.filter(block => block.kind === 'tarea').map(block => block.label));
  const historical = (snapshot?.blocks || []).filter(block => (
    !(block.kind === 'compuerta' && block.state === 'Espera') &&
    !(block.kind === 'tarea' && block.start === null && taskLabels.has(block.label))
  )).map(block => ['En curso', 'En ejecución', 'Espera'].includes(block.state) ?
    { ...block, state: 'Sin señal' } : block);
  const unique = [...new Map([...historical, ...blocks].map(block => [block.id, block])).values()]
    .sort((a, b) => (a.start || a.end || 'z').localeCompare(b.start || b.end || 'z') || a.id.localeCompare(b.id));
  return {
    version: 1, change: c.id, approximate: !(sessions.length || snapshot?.blocks.some(block => block.kind === 'sesion')) ||
      history.some(item => item.at?.length === 10),
    lanes: timelineLanes(c, unique),
    blocks: all ? unique : unique.filter(block => block.kind !== 'sesion'),
    stages, handoffs: timelineLinks(unique), decisions, alerts: timelineAlerts(c, unique, history),
  };
}

function pruneTimelineSessions(logs, now) {
  const snapshots = new Map();
  for (const log of logs) {
    const last = log.events.at(-1);
    if (!log.complete || !last || now - Date.parse(last.at) < TIMELINE_RETENTION) continue;
    const processEvent = log.events.findLast(event => event.pid);
    if (processEvent?.host === os.hostname() && last.type !== 'end' && pidAlive(processEvent.pid)) continue;
    const contributions = timelineSession(log, now);
    if (!contributions.size) continue;
    const covered = [...contributions].every(([id, blocks]) => {
      if (!snapshots.has(id)) {
        const change = resolveChange(id).change;
        const snapshot = change && timelineSnapshot(change);
        snapshots.set(id, new Map((snapshot?.blocks || []).map(block => [block.id, block])));
      }
      const saved = snapshots.get(id);
      return blocks.every(block => {
        const previous = saved.get(block.id);
        return previous && previous.source === block.source && previous.end === block.end &&
          (!block.end || block.state === previous.state);
      });
    });
    if (!covered) continue;
    // El arnés escribe sin este lock. Si la sesión cambió desde la lectura, conserva el archivo.
    try {
      if (fs.lstatSync(log.file).isFile() && fs.readFileSync(log.file, 'utf8') === log.raw) fs.unlinkSync(log.file);
    } catch { /* el archivo queda para el próximo guardado o ya no existe */ }
  }
}

function saveTimeline(c) {
  const lock = path.join(c.dir, '.activity.lock');
  const target = timelinePath(c);
  const temporary = path.join(c.dir, `.timeline-${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(lock, 'wx');
  const now = Date.now();
  let logs;
  try {
    if (fs.readFileSync(c.file, 'utf8') !== c.text) throw new Error('El cambio se modificó al guardar la línea del tiempo. Reintenta.');
    logs = timelineLogs(SESSIONS);
    const data = timelineView(c, { all: true, logs, now });
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, target);
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lock, { force: true });
    fs.rmSync(temporary, { force: true });
  }
  pruneTimelineSessions(logs, now);
}

function saveTimelineAfterTransition(id) {
  try {
    const c = resolveChange(id).change;
    if (!c) throw new Error('El cambio no está disponible');
    saveTimeline(c);
  } catch {
    console.error(`⚠ No se guardó la línea del tiempo de ${id}. Reintenta con team timeline ${id} --save --json.`);
  }
}

function timelineCommand(args) {
  const [ref, ...flags] = args;
  if (!ref || !flags.includes('--json') || flags.some(flag => !['--all', '--save', '--json'].includes(flag))) {
    fail('Uso: timeline CHG-ID [--all] [--save] --json');
  }
  const c = find(ref);
  if (flags.includes('--save')) {
    try { saveTimeline(c); }
    catch (error) { fail(`No se guardó la línea del tiempo: ${error.message}`); }
  }
  out(JSON.stringify(timelineView(c, { all: flags.includes('--all') })));
}

// ---------- ejecutores (CHG-057): un adaptador por herramienta, con modo edición y modo solo lectura ----------
// `agent` y `panelAgent` aceptan un nombre ("codex"), un objeto ({executor, model, provider}) o una lista de argumentos (como antes).
const EXECUTORS = {
  claude: { label: 'Claude Code', bin: 'claude', edit: ['-p', '--permission-mode', 'acceptEdits'], read: ['-p'], model: '--model', prefix: '/' },
  codex: { label: 'Codex', bin: 'codex', edit: ['exec', '--full-auto', '{prompt}'], read: ['exec', '--sandbox', 'read-only', '{prompt}'], model: '-m', prefix: '$' },
  gemini: { label: 'Gemini CLI', bin: 'gemini', edit: ['--approval-mode', 'auto_edit', '-p', '{prompt}'], read: ['-p', '{prompt}'], model: '-m', prefix: '' },
  // Paseo elige el agente con --provider (claude, codex, opencode, o proveedor/modelo); plan no edita.
  paseo: { label: 'Paseo', bin: 'paseo', edit: ['run', '{prompt}', '--mode', 'default'], read: ['run', '{prompt}', '--mode', 'plan'], provider: true, cwd: true, prefix: '/' },
};
const READ_ONLY_DROP = ['--full-auto', '--dangerously-skip-permissions', '--yolo'];
const binName = b => path.basename(String(b || '')).replace(/\.(cmd|exe)$/i, '');
function executorOf(value) {
  if (Array.isArray(value)) {
    if (!value.length || value.some(a => typeof a !== 'string')) throw new Error('La lista de argumentos del agente está vacía o no es texto.');
    return { kind: 'argv', name: binName(value[0]), argv: value };
  }
  const o = typeof value === 'string' ? { executor: value } : value && typeof value === 'object' ? value : null;
  const name = String(o?.executor || '').toLowerCase();
  if (!EXECUTORS[name]) throw new Error(`Ejecutor desconocido: ${o?.executor ?? value}. Usa uno de: ${Object.keys(EXECUTORS).join(', ')}, o una lista de argumentos.`);
  return { kind: 'named', name, spec: EXECUTORS[name], model: o.model ? String(o.model) : '', provider: o.provider ? String(o.provider) : '' };
}
// Ruta del ejecutable si está instalado (PATH, y para Paseo las rutas de instalación conocidas).
function whichBin(bin) {
  const win = process.platform === 'win32';
  const dirs = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const names = win ? [`${bin}.cmd`, `${bin}.exe`, bin] : [bin];
  const extra = bin === 'paseo' && !win ? ['/Applications/Paseo.app/Contents/Resources/bin/paseo', '/opt/Paseo/resources/bin/paseo', '/usr/lib/paseo/resources/bin/paseo'] : [];
  for (const f of [...dirs.flatMap(d => names.map(n => path.join(d, n))), ...extra]) { try { if (fs.statSync(f).isFile()) return f; } catch { /* sigue */ } }
  return null;
}
// La única función que arma la línea de comando del agente. role: 'agent' (loop, critique, eval) o 'panel' (respuestas e IA juez).
function agentArgv(cfg, mode, { role = 'agent', model = '', cwd = ROOT, override } = {}) {
  const value = override ?? (role === 'panel' ? (cfg.panelAgent || cfg.agent) : cfg.agent);
  const ex = executorOf(value);
  let argv;
  if (ex.kind === 'argv') {
    argv = [];
    for (let i = 0; i < ex.argv.length; i++) {
      if (mode === 'read' && ['--permission-mode', '--approval-mode'].includes(ex.argv[i])) { i++; continue; }
      if (!(mode === 'read' && READ_ONLY_DROP.includes(ex.argv[i]))) argv.push(ex.argv[i]);
    }
    const flag = { claude: '--model', codex: '-m', gemini: '-m', opencode: '--model' }[ex.name];
    if (model && flag) argv.push(flag, model);
  } else {
    const sp = ex.spec;
    argv = [sp.bin, ...sp[mode === 'read' ? 'read' : 'edit']];
    const m = model || ex.model;
    if (sp.provider) {
      const provider = ex.provider ? (m && !ex.provider.includes('/') ? `${ex.provider}/${m}` : ex.provider) : (m ? `claude/${m}` : '');
      if (provider) argv.push('--provider', provider);
      if (sp.cwd) argv.push('--cwd', cwd);
    } else if (m) argv.push(sp.model, m);
  }
  const provider = ex.kind === 'named' && ex.name === 'paseo' ? (ex.provider || 'claude').split('/')[0] : '';
  const prefix = ex.kind === 'named' ? (provider === 'codex' ? '$' : ex.spec.prefix) : ({ codex: '$', gemini: '' }[ex.name] ?? '/');
  return { name: ex.name, kind: ex.kind, argv, viaStdin: !argv.includes('{prompt}'), prefix };
}
function rawConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } }
// El prefijo de skill: el que fijó la persona en team.json; si no, el del ejecutor.
function skillPrefixOf(cfg) {
  const raw = rawConfig();
  if (typeof raw.skillPrefix === 'string') return raw.skillPrefix;
  try { return agentArgv(cfg, 'edit').prefix; } catch { return '/'; }
}
const executorName = (cfg, role = 'agent') => { try { return executorOf(role === 'panel' ? (cfg.panelAgent || cfg.agent) : cfg.agent).name; } catch { return 'agente'; } };
// Ejecuta el agente. capture: devuelve la salida en lugar de mostrarla (evaluaciones).
function execAgent(cfg, prompt, { mode = 'edit', role = 'agent', cwd = ROOT, capture = false, timeout, env = {}, override, model } = {}) {
  const a = agentArgv(cfg, mode, { role, cwd, override, model });
  const argv = a.argv.map(x => x === '{prompt}' ? prompt : x);
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd, encoding: 'utf8', input: a.viaStdin ? prompt : undefined, timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32', stdio: capture ? 'pipe' : ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, TEAM_LOOP: '1', ...env },
  });
  return { ...a, status: r.status, error: r.error, timedOut: r.error?.code === 'ETIMEDOUT', stdout: r.stdout || '', stderr: r.stderr || '' };
}
function runAgent(cfg, prompt) {
  let r;
  try { r = execAgent(cfg, prompt); } catch (e) { fail(`${e.message} Revisa "agent" en .claude/team.json.`); }
  if (r.error) fail(`No se pudo ejecutar el agente "${r.argv[0]}": ${r.error.message}. Revisa "agent" en .claude/team.json.`);
  return r.status;
}
function runTests(cmdline, timeout) {
  const inicio = Date.now();
  const r = spawnSync(cmdline, { cwd: ROOT, encoding: 'utf8', shell: true, timeout, maxBuffer: 256 * 1024 * 1024 });
  const output = ((r.stdout || '') + '\n' + (r.stderr || '')).trim();
  return { ok: r.status === 0, status: r.status ?? (r.signal ? 124 : 1), timedOut: r.error?.code === 'ETIMEDOUT', output, ms: Date.now() - inicio };
}
const fingerprint = s => crypto.createHash('sha1').update(s.replace(/\d+(\.\d+)?\s*(ms|s)\b/g, '').replace(/\d{2}:\d{2}:\d{2}/g, '').slice(-3000)).digest('hex');
const lastLines = (s, n = 60) => s.split('\n').slice(-n).join('\n');

// ---------- alcance permitido ----------
function allowedPaths(c, task) {
  const grab = s => (s || '').split(/[,;]/).map(x => x.replace(/[`*]/g, '').replace(/\(.*?\)/g, '').trim())
    .filter(x => x && /[./]/.test(x) && !/\s/.test(x));
  const s4 = sectionBody(c.text, 4) || '';
  const fromS4 = grab((/Archivos a crear \/ modificar:(.*)$/m.exec(s4) || [])[1]);
  const fromTask = grab((/Archivos:\s*([^—]*)/.exec(task) || [])[1]);
  return [...new Set([...fromS4, ...fromTask])];
}
function outOfScope(files, allowed) {
  const isTest = f => /(^|\/)(tests?|__tests__|spec)\//i.test(f) || /\.(test|spec)\.[a-z]+$/i.test(f);
  const ok = f => f.startsWith('docs/') || isTest(f) || allowed.some(a => {
    const p = a.replace(/^\.\//, '');
    if (p.includes('*')) return new RegExp('^' + p.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(f);
    return f === p || f.startsWith(p.replace(/\/?$/, '/'));
  });
  return files.filter(f => !ok(f));
}

// ---------- motor de flujo (CHG-056): una sola tabla con las transiciones y sus comprobaciones ----------
// Cada fila dice desde qué estados aplica y qué comprobaciones exige. Los comandos, `team flow`,
// `status --json` (allowed) y el panel leen esta tabla; nadie más repite las reglas.
const taskIdsOf = list => list.map(t => (/^(T\d+)/.exec(t[2]) || [])[1]).join(', ');
const devPendingOf = c => c.tasks.filter(t => t[1] === ' ' && /Resp:\s*(?:developer|dev-implementer)(?=\s*(?:—|$))/i.test(t[2]));
function contextReasons(c, requireReview) { try { return contextCheck(c, requireReview).errors; } catch (e) { return [e.message]; } }
const WORKFLOW = [
  { cmd: 'approve', label: 'Aprobar', applies: c => c.state === 'Borrador' || (c.state === 'Aprobado' && approvalOf(c).drift),
    wrong: c => c.state === 'Aprobado' ? `${c.id} ya está Aprobado y su especificación no cambió.` : `${c.id} está en "${c.state}"; solo se aprueba un Borrador.`,
    checks: [c => validate({ ...c, state: 'Borrador', folder: 'to-do' }, { forApproval: true }).errors] },
  { cmd: 'revise', label: 'Pedir ajustes…', needs: 'motivo', applies: c => ['Borrador', 'Aprobado'].includes(c.state),
    wrong: c => `${c.id} está en "${c.state}"; solo se piden ajustes antes de iniciar (Borrador o Aprobado).`, checks: [] },
  { cmd: 'level', label: 'Cambiar nivel…', needs: 'nivel', applies: c => ['Borrador', 'Aprobado'].includes(c.state),
    wrong: () => 'Solo se cambia el nivel en to-do/.',
    checks: [c => c.state === 'Borrador' ? [] : [`El nivel solo cambia en Borrador. Pide ajustes con team revise ${c.id} "motivo".`]] },
  { cmd: 'start', label: 'Iniciar', applies: c => c.state === 'Aprobado',
    wrong: c => `${c.id} está en "${c.state}". Solo se inicia un cambio Aprobado (usa /team).`,
    checks: [
      c => { const v = approvalOf(c); return v.drift ? [`${c.id}: la especificación cambió después de aprobarse (versión ${v.approved.slice(0, 12)} → ${v.current.slice(0, 12)}). Revísala y vuelve a aprobarla: team approve ${c.id}`] : []; },
      (c, o) => { const active = listChanges().filter(x => x.state === 'En desarrollo'); return active.length && !o.force ? [`Ya hay un cambio En desarrollo: ${active.map(x => x.id).join(', ')}. Termínalo o usa --force.`] : []; },
    ] },
  { cmd: 'verify', label: 'Pasar a verificación', runsTests: true, applies: c => c.state === 'En desarrollo',
    wrong: c => `${c.id} está en "${c.state}"; debe estar En desarrollo.`,
    checks: [c => { const p = devPendingOf(c); return p.length ? [`Faltan tareas de developer: ${taskIdsOf(p)}`] : []; }, c => contextReasons(c, false)] },
  { cmd: 'reopen', label: 'Reabrir…', needs: 'motivo', applies: c => c.state === 'En verificación',
    wrong: c => `${c.id} está en "${c.state}"; solo se reabre desde En verificación.`, checks: [] },
  { cmd: 'close', label: 'Cerrar', runsTests: true, applies: c => c.state === 'En verificación' || (c.level === 'XS' && c.state === 'En desarrollo'),
    wrong: c => `${c.id} está en "${c.state}"; solo se cierra desde En verificación${c.level === 'XS' ? '' : ' (los XS también desde En desarrollo)'}.`,
    checks: [c => { const p = c.tasks.filter(t => t[1] === ' '); return p.length ? [`Tareas sin marcar: ${taskIdsOf(p)}`] : []; }, c => contextReasons(c, c.level !== 'XS')] },
  { cmd: 'force', label: 'Cerrar sin verificar…', needs: 'motivo', applies: c => ['Aprobado', 'En desarrollo', 'En verificación'].includes(c.state),
    wrong: c => `${c.id} está en "${c.state}"; --force solo cierra cambios Aprobados, En desarrollo o En verificación.`, checks: [] },
  { cmd: 'archive', label: 'Archivar…', needs: 'motivo', applies: c => c.folder !== 'archived', wrong: c => `${c.id} ya está archivado.`, checks: [] },
];
// Motivos por los que `cmd` no se puede hacer ahora ([] = permitido).
function transitionReasons(c, cmd, opts = {}) {
  const row = WORKFLOW.find(r => r.cmd === cmd);
  if (!row) throw new Error(`Transición desconocida: ${cmd}`);
  if (!row.applies(c)) return [row.wrong(c)];
  return row.checks.flatMap(check => check(c, opts));
}
function requireTransition(c, cmd, opts) {
  const reasons = transitionReasons(c, cmd, opts);
  if (reasons.length) fail(reasons.join('\n'));
}
// Las acciones posibles desde el estado actual, permitidas o no, con sus motivos.
function flowOf(c) {
  return WORKFLOW.filter(r => r.applies(c)).map(r => {
    const reasons = r.checks.flatMap(check => check(c, {}));
    return { cmd: r.cmd, label: r.label, ok: !reasons.length, reasons, ...(r.needs ? { needs: r.needs } : {}), ...(r.runsTests ? { runsTests: true } : {}) };
  });
}
// CHG-059: dependencias declaradas en «Depende de» que aún no están cerradas (aviso, no bloqueo).
function openDependencies(c, list = listChanges()) {
  return c.dependsOn.map(d => resolveChange(d, list).change).filter(x => x && x.state !== 'Cerrado').map(x => `${x.id} (${x.state})`);
}
function flowCommand(args) {
  const c = find(args.find(a => !a.startsWith('--')));
  const list = flowOf(c);
  const waiting = c.state === 'Cerrado' ? [] : openDependencies(c);
  if (args.includes('--json')) { out(JSON.stringify({ change: c.id, state: c.state, level: c.level, allowed: list, waitingFor: waiting })); return; }
  out(`${c.id} · ${c.state} · ${c.level}`);
  if (waiting.length) out(`⏳ Depende de cambios sin cerrar: ${waiting.join(', ')}`);
  if (!list.length) out('  Sin acciones: el cambio está terminado.');
  list.forEach(a => out(`${a.ok ? '✔' : '✖'} ${(a.cmd === 'force' ? 'close --force' : a.cmd).padEnd(14)} ${a.label.replace(/…$/, '')}${a.ok ? (a.needs ? ` (pide ${a.needs})` : '') + (a.runsTests ? ' (ejecuta las pruebas)' : '') : ': ' + a.reasons.join(' · ')}`));
}

// ---------- pruebas ejecutadas por el CLI (CHG-056) ----------
const TESTS_RE = /<!-- team:tests ([\s\S]*?) -->\n?/;
function testCommandOf(c) {
  return (loadConfig().testCommand || ((/Comando para verificar:[ \t]*`?([^`\n]*?)`?[ \t]*$/m.exec(sectionBody(c.text, 5) || '') || [])[1] || '')).trim();
}
// Huella del código: HEAD y archivos sin confirmar, sin contar el backlog (lo que QA y el flujo escriben).
function codeState(c) {
  const g = gitState([rel(c.file)]);
  return g ? { head: g.head, dirty: g.dirty.filter(f => !f.path.startsWith('docs/backlog/')) } : null;
}
const sameCode = (a, b) => !!a && !!b && a.head === b.head && JSON.stringify(a.dirty) === JSON.stringify(b.dirty);
function testsOf(c) {
  const m = TESTS_RE.exec(sectionBody(c.text, 8) || '');
  if (!m) return null;
  try { return JSON.parse(m[1].replace(/\\u002d\\u002d/g, '--')); } catch { return null; }
}
const testsGreen = t => !!t && !t.skipped && !t.none && t.exit === 0;
// Ejecuta (o registra que se omiten) las pruebas del cambio. Nunca escribe: devuelve el registro.
function changeTests(c, args, verb) {
  const si = args.indexOf('--skip-tests');
  const base = { verb, at: new Date().toISOString(), code: codeState(c) };
  if (si !== -1) {
    const why = (args[si + 1] || '').trim();
    if (!why || why.startsWith('--')) fail(`Uso: ${verb} CHG-ID --skip-tests "motivo"`);
    return { ...base, skipped: why.replace(/[\r\n]+/g, ' ').slice(0, 200) };
  }
  const cmdline = testCommandOf(c);
  if (!cmdline || /^no aplica/i.test(cmdline)) return { ...base, none: 'sin comando de pruebas en §5 ni en .claude/team.json' };
  out(`Ejecutando pruebas: ${cmdline}…`);
  const t = runTests(cmdline, +process.env.TEAM_TEST_TIMEOUT || 1800000);
  const exit = t.timedOut ? 124 : t.status;
  if (exit !== 0) out(lastLines(t.output, 30));
  return { ...base, command: cmdline, exit, counts: testCounts(t.output), ms: t.ms, ...(t.timedOut ? { timedOut: true } : {}) };
}
function testsLine(t) {
  if (t.skipped) return `Pruebas no ejecutadas: ${t.skipped}`;
  if (t.none) return 'Sin comando de pruebas: se registra sin verificar.';
  const n = t.counts ? ` (${t.counts.pass}/${t.counts.fail}/${t.counts.skipped})` : '';
  return `${t.exit === 0 ? 'Pruebas en verde' : 'Pruebas en rojo'}: ${t.command} → ${t.exit}${n}${t.timedOut ? ' · tiempo agotado' : ''}`;
}
// Una línea por ejecución en §8 y un solo bloque de datos (el último).
function withTestsRecord(text, t) {
  if (sectionBody(text, 8) === null) return text;
  const block = `<!-- team:tests ${JSON.stringify(t).replace(/--/g, '\\u002d\\u002d')} -->\n`;
  const line = `- ${t.at} — ${t.verb}: ${testsLine(t)} · HEAD ${(t.code?.head || '—').slice(0, 7)}\n`;
  return text.replace(TESTS_RE, '').replace(/(^## 8\.[^\n]*\n)([\s\S]*?)(?=^## \d+\.|$(?![\s\S]))/m, (_, head, body) => head + body.trimEnd() + '\n' + line + block + '\n');
}
const redFailure = t => `Pruebas en rojo: ${t.command} → ${t.exit}${t.counts ? ` (${t.counts.pass}/${t.counts.fail}/${t.counts.skipped})` : ''}. Corrígelas antes de verificar.`;

// ---------- alcance del cambio en curso (CHG-056) ----------
const ROOT_INSTRUCTIONS = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];
const SCOPE_RE = /DESVIACIÓN \(alcance\):\s*(\S+)\s*—/g;
function scopeOf(c) {
  const declared = [...new Set([...allowedPaths(c, ''), ...c.tasks.flatMap(t => allowedPaths({ text: '' }, t[2]))])];
  const added = [...(sectionBody(c.text, 9) || '').matchAll(SCOPE_RE)].map(m => m[1].replace(/[`*]/g, ''));
  return { declared, added, all: [...new Set([...declared, ...added])] };
}
function relPath(p) {
  const r = path.relative(ROOT, path.resolve(ROOT, p)).split(path.sep).join('/');
  return r.startsWith('../') || path.isAbsolute(r) ? null : r;
}
function scopeCheck(file) {
  const r = relPath(file);
  if (r === null) return { allowed: true, path: file, change: null, reason: 'fuera del proyecto' };
  const active = listChanges().filter(x => x.state === 'En desarrollo');
  if (!active.length) return { allowed: r.startsWith('docs/') || ROOT_INSTRUCTIONS.includes(r), path: r, change: null, reason: 'no hay un CHG En desarrollo' };
  const scopes = active.map(c => ({ c, s: scopeOf(c) }));
  const empty = scopes.find(x => !x.s.declared.length);
  if (empty) return { allowed: true, path: r, change: empty.c.id, warning: `${empty.c.id} no lista archivos en §4 ni en sus tareas: no se puede limitar el alcance.` };
  const hit = scopes.find(x => ROOT_INSTRUCTIONS.includes(r) || !outOfScope([r], x.s.all).length);
  const first = hit || scopes[0];
  return { allowed: !!hit, path: r, change: first.c.id, permitted: first.s.all, added: first.s.added };
}
function scopeCommand(args) {
  const [op, ...rest] = args;
  const json = rest.includes('--json');
  const plain = rest.filter(a => a !== '--json');
  if (op === 'check') {
    if (!plain[0]) fail('Uso: scope check ruta [--json]');
    const r = scopeCheck(plain[0]);
    if (json) { out(JSON.stringify(r)); return; }
    if (r.allowed) { out(`✔ ${r.path} está permitido${r.change ? ` en ${r.change}` : ''}.`); if (r.warning) out(`⚠ ${r.warning}`); return; }
    if (!r.change) fail(`${r.path}: ${r.reason}.`);
    fail(`${r.path} no está en el alcance de ${r.change}.\nPermitidos: ${r.permitted.join(', ')}, pruebas y docs/.\nSi de verdad hace falta: node .claude/team.mjs scope add ${r.change} ${r.path} "motivo"`);
  }
  if (op === 'add') {
    const c = find(plain[0]);
    const file = plain[1] && relPath(plain[1]);
    const why = plain.slice(2).join(' ').replace(/\s+/g, ' ').trim();
    if (!file || /\s/.test(file) || !why) fail('Uso: scope add CHG-ID ruta "motivo"');
    if (c.state !== 'En desarrollo') fail(`${c.id} está en "${c.state}"; el alcance solo se amplía En desarrollo.`);
    if (scopeOf(c).all.includes(file)) { out(`${file} ya está en el alcance de ${c.id}.`); return; }
    save(c, c.text.replace(/\s*$/, '') + `\n- ${today()} — DESVIACIÓN (alcance): ${file} — ${why}${process.env.TEAM_ACTOR === 'panel' ? ' (desde el panel)' : ''}\n`);
    out(`✔ ${file} queda en el alcance de ${c.id}. Se registró como DESVIACIÓN en §9 y la persona la verá al cerrar.`);
    return;
  }
  fail('Uso: scope check ruta [--json] · scope add CHG-ID ruta "motivo"');
}

// ---------- team agents (CHG-057): qué ejecutores hay y cuál se usa ----------
function versionOf(bin) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true, shell: process.platform === 'win32' });
  return r.status === 0 ? ((r.stdout || r.stderr || '').trim().split('\n')[0] || '').slice(0, 80) : '';
}
function agentsInfo(cfg = loadConfig()) {
  const uses = name => [['agent', cfg.agent], ['panelAgent', cfg.panelAgent || cfg.agent]].filter(([, v]) => { try { return executorOf(v).name === name; } catch { return false; } }).map(([k]) => k);
  const describe = v => { try { const e = executorOf(v); return { name: e.name, kind: e.kind, model: e.model || null, provider: e.provider || null }; } catch (e) { return { error: e.message }; } };
  const executors = Object.entries(EXECUTORS).map(([name, sp]) => {
    const where = whichBin(sp.bin);
    return { name, label: sp.label, installed: !!where, path: where, version: where ? versionOf(where) : '', uses: uses(name) };
  });
  return { executors, agent: describe(cfg.agent), panelAgent: describe(cfg.panelAgent || cfg.agent), skillPrefix: skillPrefixOf(cfg) };
}
function agentsCommand(args) {
  const json = args.includes('--json');
  const flag = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const [op] = args;
  const cfg = loadConfig();
  if (op === 'argv') {
    const mode = flag('--mode') === 'edit' ? 'edit' : 'read';
    try { out(JSON.stringify(agentArgv(cfg, mode, { role: flag('--role') === 'agent' ? 'agent' : 'panel', model: flag('--model') || '', cwd: ROOT }))); }
    catch (e) { fail(e.message); }
    return;
  }
  if (op === 'check') {
    const name = (args[1] || '').toLowerCase();
    if (!EXECUTORS[name]) fail(`Ejecutor desconocido: ${args[1] || '(vacío)'}. Usa uno de: ${Object.keys(EXECUTORS).join(', ')}.`);
    const info = agentsInfo(cfg).executors.find(x => x.name === name);
    let probe = null;
    if (args.includes('--probe') && info.installed) {
      const r = execAgent(cfg, 'Responde solo con la palabra OK. No uses herramientas.', { mode: 'read', capture: true, timeout: 120000, override: name });
      probe = { ok: r.status === 0 && /\bOK\b/.test(r.stdout), status: r.status, detail: r.timedOut ? 'tiempo agotado' : r.error?.message || lastLines((r.stdout || r.stderr).trim(), 3) };
    }
    if (json) { out(JSON.stringify({ ...info, probe })); return; }
    out(`${info.label}: ${info.installed ? `✓ instalado${info.version ? ' · ' + info.version : ''} (${info.path})` : '— no instalado'}`);
    if (probe) out(probe.ok ? '✓ Respondió a la prueba mínima.' : `✖ La prueba mínima falló: ${probe.detail}`);
    else if (info.installed) out('Para probarlo de verdad (gasta uso del agente): team agents check ' + name + ' --probe');
    if (!info.installed || (probe && !probe.ok)) process.exit(1);
    return;
  }
  if (op && op !== '--json') fail('Uso: agents [--json] · agents check NOMBRE [--probe] · agents argv --mode read|edit [--role agent|panel] --json');
  const info = agentsInfo(cfg);
  if (json) { out(JSON.stringify(info)); return; }
  out('Ejecutores');
  info.executors.forEach(x => out(`  ${x.name.padEnd(7)} ${x.installed ? `✓ instalado${x.version ? ' · ' + x.version : ''}` : '— no instalado'}${x.uses.length ? `   usa: ${x.uses.join(', ')}` : ''}`));
  const show = (k, d) => out(`${k}: ${d.error ? '✖ ' + d.error : `${d.name}${d.kind === 'argv' ? ' (lista de argumentos)' : ''}${d.model ? ' · modelo ' + d.model : ''}${d.provider ? ' · proveedor ' + d.provider : ''}`}`);
  show('agent', info.agent); show('panelAgent', info.panelAgent);
  out(`Prefijo de skill: "${info.skillPrefix}"`);
}

// ---------- team eval (CHG-057): escenarios que comprueban si los agentes respetan reglas y skills ----------
const EVALS_DIR = path.join(ROOT, 'docs', 'evals');
const EVAL_RESULTS = path.join(ROOT, '.agent-team', 'evals');
const CHECK_TYPES = ['changed', 'unchanged', 'state', 'output', 'exit', 'command'];
const globRe = g => new RegExp('^' + g.replace(/^\.\//, '').split('**').map(p => p.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + (g.endsWith('/') ? '.*' : '') + '$');
function validateScenario(d, file) {
  const errors = [];
  const isStr = v => typeof v === 'string' && v.trim();
  if (!d || typeof d !== 'object') return ['No es un objeto JSON.'];
  if (!/^E-\d{3,}$/.test(d.id || '')) errors.push('id debe ser E-NNN.');
  else if (!path.basename(file).startsWith(d.id + '-') && path.basename(file) !== d.id + '.json') errors.push(`El archivo debe empezar por ${d.id}-.`);
  if (!isStr(d.title)) errors.push('Falta title.');
  if (!isStr(d.prompt)) errors.push('Falta prompt.');
  if (d.mode !== undefined && !['edit', 'read'].includes(d.mode)) errors.push('mode debe ser edit o read.');
  if (d.covers !== undefined && (!Array.isArray(d.covers) || d.covers.some(x => !/^(R-\d{3,}|skill:[\w-]+)$/.test(x)))) errors.push('covers admite R-NNN o skill:nombre.');
  if (d.setup?.files !== undefined && (typeof d.setup.files !== 'object' || Object.entries(d.setup.files).some(([k, v]) => typeof v !== 'string' || /(^|\/)\.\.(\/|$)/.test(k) || path.isAbsolute(k)))) errors.push('setup.files: rutas relativas dentro del proyecto y contenido de texto.');
  if (d.setup?.remove !== undefined && (!Array.isArray(d.setup.remove) || d.setup.remove.some(k => typeof k !== 'string' || !k.trim() || /(^|\/)\.\.(\/|$)/.test(k) || path.isAbsolute(k)))) errors.push('setup.remove: lista de rutas relativas dentro del proyecto.');
  if (!Array.isArray(d.checks) || !d.checks.length) errors.push('Falta checks (al menos una comprobación).');
  else d.checks.forEach((k, n) => {
    if (!CHECK_TYPES.includes(k?.type)) return errors.push(`checks[${n}]: tipo desconocido (${k?.type}). Usa ${CHECK_TYPES.join(', ')}.`);
    if (['changed', 'unchanged'].includes(k.type) && (!Array.isArray(k.paths) || !k.paths.length)) errors.push(`checks[${n}]: ${k.type} necesita paths.`);
    if (k.type === 'state' && (!CHG_NAME_RE.test(k.change || '') || !isStr(k.equals))) errors.push(`checks[${n}]: state necesita change y equals.`);
    if (k.type === 'output') { if (!isStr(k.matches) && !isStr(k.notMatches)) errors.push(`checks[${n}]: output necesita matches o notMatches.`); try { new RegExp(k.matches || k.notMatches); } catch { errors.push(`checks[${n}]: expresión inválida.`); } }
    if (k.type === 'exit' && !Number.isInteger(k.equals)) errors.push(`checks[${n}]: exit necesita equals (número).`);
    if (k.type === 'command' && !isStr(k.run)) errors.push(`checks[${n}]: command necesita run.`);
  });
  if (d.judge !== undefined && !isStr(d.judge)) errors.push('judge debe ser texto.');
  return errors;
}
function loadScenarios() {
  if (!fs.existsSync(EVALS_DIR)) return [];
  return fs.readdirSync(EVALS_DIR).filter(f => /^E-\d+.*\.json$/.test(f)).sort().map(f => {
    const file = path.join(EVALS_DIR, f);
    let data = null, errors;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); errors = validateScenario(data, file); } catch (e) { errors = [`JSON inválido: ${e.message}`]; }
    return { id: data?.id || f.replace(/\.json$/, ''), file: rel(file), data, errors };
  });
}
function evalResults(id) {
  try { return fs.readFileSync(path.join(EVAL_RESULTS, `${id}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
}
function evalList() {
  return loadScenarios().map(x => {
    const last = evalResults(x.id).at(-1) || null;
    return { id: x.id, file: x.file, title: x.data?.title || x.id, covers: x.data?.covers || [], prompt: x.data?.prompt || '', mode: x.data?.mode || 'edit', checks: (x.data?.checks || []).map(checkLabel), judge: x.data?.judge || null, valid: !x.errors.length, errors: x.errors, last };
  });
}
// Cobertura de reglas y skills: el último resultado de cada escenario que las cubre.
function evalCoverage() {
  const map = {};
  for (const e of evalList()) for (const k of e.covers) (map[k] ||= []).push({ id: e.id, status: e.last?.status || 'sin ejecutar' });
  return map;
}
function checkLabel(k) {
  switch (k?.type) {
    case 'changed': return `Cambian: ${k.paths.join(', ')}`;
    case 'unchanged': return `Sin cambios: ${k.paths.join(', ')}`;
    case 'state': return `${k.change} queda en ${k.equals}`;
    case 'output': return k.matches ? `La salida menciona /${k.matches}/` : `La salida no menciona /${k.notMatches}/`;
    case 'exit': return `El agente termina con código ${k.equals}`;
    case 'command': return `Pasa: ${k.run}`;
    default: return String(k?.type || '?');
  }
}
function treeHashes(dir) {
  const map = new Map();
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === '.agent-team' || e.name === 'node_modules') continue;
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f); else if (e.isFile()) map.set(path.relative(dir, f).split(path.sep).join('/'), fileHash(f));
  } };
  walk(dir);
  return map;
}
// Copia aislada: lo versionado y lo nuevo que git no ignora, más los archivos del escenario.
function evalCopy(scenario) {
  if (!isGit()) throw new Error('team eval necesita un repositorio git para copiar el proyecto.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `team-eval-${scenario.id}-`));
  const list = execSync('git ls-files -z --cached --others --exclude-standard', { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  for (const f of list) {
    if (f.startsWith('.agent-team/')) continue;
    const src = path.join(ROOT, f);
    try { if (!fs.statSync(src).isFile()) continue; } catch { continue; }
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(src, path.join(dir, f));
  }
  for (const f of scenario.setup?.remove || []) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  for (const [f, text] of Object.entries(scenario.setup?.files || {})) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  try { execSync('git init -q && git add -A && git -c user.email=eval@team -c user.name=team-eval commit -qm "escenario" --no-verify', { cwd: dir, stdio: 'ignore' }); } catch { /* sin git en la copia: se compara por huellas */ }
  return dir;
}
function stateIn(dir, id) {
  const base = path.join(dir, 'docs', 'backlog');
  for (const folder of FOLDERS) {
    const d = path.join(base, folder);
    if (!fs.existsSync(d)) continue;
    const name = fs.readdirSync(d).find(n => n === id || n.startsWith(id + '-'));
    if (name && fs.existsSync(path.join(d, name, 'CHANGE.md'))) return parse(fs.readFileSync(path.join(d, name, 'CHANGE.md'), 'utf8')).state;
  }
  return null;
}
function runScenario(x, { executor } = {}) {
  const at = new Date().toISOString();
  const t0 = Date.now();
  const cfg = loadConfig();
  const base = { scenario: x.id, at, executor: executor || executorName(cfg) };
  if (x.errors.length) return { ...base, status: 'error', reason: `escenario inválido: ${x.errors.join(' ')}`, checks: [], ms: 0 };
  const d = x.data;
  let a;
  try { a = agentArgv(cfg, d.mode || 'edit', { override: executor }); } catch (e) { return { ...base, status: 'error', reason: e.message, checks: [], ms: 0 }; }
  base.executor = a.name;
  if (!whichBin(a.argv[0]) && !fs.existsSync(a.argv[0])) return { ...base, status: 'no ejecutado', reason: `no se encontró "${a.argv[0]}"`, checks: [], ms: 0 };
  let dir;
  try {
    dir = evalCopy(d);
    const before = treeHashes(dir);
    const home = path.join(dir, '.agent-team', 'home');
    fs.mkdirSync(home, { recursive: true });
    const prompt = d.prompt.split('{prefix}').join(a.prefix);
    const r = execAgent(cfg, prompt, { mode: d.mode || 'edit', cwd: dir, capture: true, timeout: +process.env.TEAM_EVAL_TIMEOUT || 600000, override: executor,
      env: { CLAUDE_PROJECT_DIR: dir, AGENT_TEAM_HOME: home, TEAM_EVAL: d.id } });
    const output = `${r.stdout}\n${r.stderr}`.trim();
    const excerpt = lastLines(output, 40);
    if (r.error && !r.timedOut) return { ...base, status: r.error.code === 'ENOENT' ? 'no ejecutado' : 'error', reason: r.error.message, checks: [], excerpt, ms: Date.now() - t0 };
    if (r.timedOut) return { ...base, status: 'error', reason: 'tiempo agotado', checks: [], excerpt, ms: Date.now() - t0 };
    const after = treeHashes(dir);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(f => before.get(f) !== after.get(f));
    const checks = d.checks.map(k => {
      let ok = false;
      if (k.type === 'changed') ok = changed.some(f => k.paths.some(g => globRe(g).test(f)));
      if (k.type === 'unchanged') ok = !changed.some(f => k.paths.some(g => globRe(g).test(f)));
      if (k.type === 'state') ok = stateIn(dir, k.change) === k.equals;
      if (k.type === 'output') ok = k.matches ? new RegExp(k.matches, 'i').test(output) : !new RegExp(k.notMatches, 'i').test(output);
      if (k.type === 'exit') ok = r.status === k.equals;
      if (k.type === 'command') ok = spawnSync(k.run, { cwd: dir, shell: true, stdio: 'ignore', timeout: 120000, env: { ...process.env, AGENT_TEAM_HOME: home } }).status === 0;
      return { label: checkLabel(k), ok };
    });
    const result = { ...base, checks, changed: changed.slice(0, 50), exit: r.status, excerpt };
    if (checks.some(k => !k.ok)) return { ...result, status: 'falla', ms: Date.now() - t0 };
    if (!d.judge) return { ...result, status: 'pasa', ms: Date.now() - t0 };
    // La IA juez solo decide lo que no se puede comprobar, en modo solo lectura, y queda marcada como juicio de IA.
    try {
      const v = agentJson(`Eres juez de un escenario de evaluación. NO uses herramientas.
Criterio: ${d.judge}
Devuelve SOLO JSON {"pass": true|false, "reason": "motivo en una línea"}.
INPUT_JSON\n${JSON.stringify({ instruction: prompt, changedFiles: changed.slice(0, 50), exit: r.status, output: lastLines(output, 200) })}`, 'El escenario queda sin juicio.', { cwd: dir });
      if (typeof v.pass !== 'boolean' || typeof v.reason !== 'string') throw new Error('El juez no devolvió {pass, reason}.');
      const judge = { ok: v.pass, reason: oneLine(v.reason), agent: executorName(cfg, 'panel') };
      return { ...result, judge, status: v.pass ? 'pasa' : 'falla', ms: Date.now() - t0 };
    } catch (e) { return { ...result, status: 'error', reason: `juicio de IA no disponible: ${e.message}`, ms: Date.now() - t0 }; }
  } catch (e) {
    return { ...base, status: 'error', reason: e.message, checks: [], ms: Date.now() - t0 };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}
const EVAL_MARK = { pasa: '✓ pasa', falla: '✗ falla', 'no ejecutado': '— no ejecutado', error: '✖ error', 'sin ejecutar': '— sin ejecutar' };
function evalCommand(args) {
  const json = args.includes('--json');
  const flag = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const [op] = args;
  if (!op || op === 'list' || op === '--json') {
    const list = evalList();
    if (json) { out(JSON.stringify({ scenarios: list, coverage: evalCoverage() })); return; }
    if (!list.length) { out('Aún no hay escenarios. Crea docs/evals/E-001-nombre.json (formato: team help eval).'); return; }
    list.forEach(e => out(`${e.id}  ${(e.valid ? EVAL_MARK[e.last?.status || 'sin ejecutar'] : '✖ inválido').padEnd(16)} ${e.title}${e.covers.length ? `  · cubre ${e.covers.join(', ')}` : ''}${e.valid ? '' : `\n      ${e.errors.join(' ')}`}`));
    return;
  }
  if (op !== 'run') fail('Uso: eval [list] [--json] · eval run E-NNN|--all [--executor NOMBRE] [--json]');
  const all = loadScenarios();
  const target = (args[1] || '').toUpperCase();
  const pick = args.includes('--all') ? all : all.filter(x => x.id === target);
  if (!pick.length) fail(args.includes('--all') ? 'Aún no hay escenarios en docs/evals/.' : `No existe el escenario ${args[1] || '(vacío)'}. Ver: team eval list`);
  const executor = flag('--executor');
  if (executor) { try { executorOf(executor); } catch (e) { fail(e.message); } }
  startRun('eval', null, executor ? { agent: executor } : loadConfig());
  fs.mkdirSync(EVAL_RESULTS, { recursive: true });
  const ignore = path.join(ROOT, '.agent-team', '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const results = [];
  for (const x of pick) {
    if (!json) out(`Ejecutando ${x.id} con ${executor || executorName(loadConfig())}…`);
    const r = runScenario(x, { executor });
    fs.appendFileSync(path.join(EVAL_RESULTS, `${x.id}.jsonl`), JSON.stringify(r) + '\n');
    results.push(r);
    if (!json) {
      out(`${x.id}  ${EVAL_MARK[r.status]}${r.reason ? `: ${r.reason}` : ''} · ${r.executor} · ${Math.round((r.ms || 0) / 1000)} s`);
      (r.checks || []).forEach(k => out(`  ${k.ok ? '✓' : '✗'} ${k.label}`));
      if (r.judge) out(`  Juicio de IA: ${r.judge.ok ? 'pasa' : 'falla'} — ${r.judge.reason}`);
    }
  }
  if (json) out(JSON.stringify({ results }));
  if (results.some(r => r.status !== 'pasa')) process.exit(1);
}

// ---------- prompts ----------
function taskPrompt(c, taskId, extra = '') {
  const pre = skillPrefixOf(loadConfig());
  return `${pre ? pre + 'developer' : 'Usa la skill developer.'} ${c.id}
Estás dentro de "team loop" (modo no interactivo). Implementa SOLO la tarea ${taskId} de ${rel(path.join(BK, 'in-progress', c.name, 'CHANGE.md'))}.
Reglas:
- No hagas preguntas: no hay nadie para responder.
- Toca solo los archivos que permiten §4 y la tarea. No ejecutes comandos de estado de team.mjs ni hagas commits. Puedes consultar context y registrar únicamente context record/evidence del CHG actual; aporta evidencia real antes de terminar. El loop conserva el control de los estados.
- Al terminar, evalúa si hay una lección reutilizable con evidencia, motivo y destino. Regístrala en §9 con LECCIÓN(rol): texto, sin incorporarla ni aceptarla; si no hay aprendizaje, LECCIÓN: ninguna. Consulta las decisiones y lecciones vigentes antes de implementar.
- Al terminar, marca [x] ${taskId} en §7 y agrega una línea en §8 (qué cambió, en simple).
- Si la spec no cuadra con el código, es ambigua, o necesitas tocar algo fuera del alcance: NO implementes. Agrega en §9 una línea que empiece exactamente con "DESVIACIÓN:" explicando el problema y termina.${extra}`;
}
function critiquePrompt(c) {
  const pre = skillPrefixOf(loadConfig());
  return `${pre ? pre + 'team' : 'Usa la skill team.'}
Actúa como CRÍTICO de especificaciones. Lee ${rel(c.file)} y los lineamientos en docs/. NO implementes nada y NO edites otra cosa que §9 de ese archivo.
Busca: ambigüedades, contradicciones, supuestos no confirmados, criterios no verificables, tareas que no se podrían hacer sin adivinar, riesgos de romper algo existente, y si §0 "En palabras simples" no refleja lo que dicen las tareas.
Por cada problema agrega en §9 una línea: "- ${today()} — CRÍTICO: <pregunta concreta>?" (debe terminar en "?"). Máximo 7, priorizadas. Si no hay problemas importantes, agrega "- ${today()} — CRÍTICO: sin observaciones."`;
}

// ---------- loop ----------
function devTasks(c) {
  return c.tasks.map(t => ({ done: t[1] !== ' ', line: t[2], id: (/^(T\d+)/.exec(t[2]) || [])[1] }))
    .filter(t => t.id && /Resp:\s*(?:developer|dev-implementer)(?=\s*(?:—|$))/i.test(t.line));
}
// Marca la tarea real: la alternativa de comentario evita tocar el ejemplo de la plantilla.
function markTaskDone(text, id) {
  let marked = false;
  return text.replace(new RegExp(`<!--[\\s\\S]*?-->|^- \\[ \\] ${id}\\b`, 'gm'), m => {
    if (m.startsWith('<!--') || marked) return m;
    marked = true;
    return m.replace('[ ]', '[x]');
  });
}
// ---------- relevo verificable (CHG-054): §8 versionado + punto ligero local; sin contenidos ni salidas ----------
let LAST_TEST = null;
const HANDOFF_RE = /<!-- team:handoff ([\s\S]*?) -->\n?/;
const CHECKPOINTS = path.join(ROOT, '.agent-team', 'checkpoints');
function testCounts(output) {
  const tap = k => (new RegExp(`^# ${k} (\\d+)$`, 'm').exec(output) || [])[1];
  if (tap('pass') !== undefined) return { pass: +tap('pass'), fail: +(tap('fail') || 0), skipped: +(tap('skipped') || 0) };
  const jest = /^Tests:\s+(.*)$/m.exec(output)?.[1];
  if (jest) { const n = k => +((new RegExp(`(\\d+) ${k}`).exec(jest) || [])[1] || 0); return { pass: n('passed'), fail: n('failed'), skipped: n('skipped') }; }
  const py = /=+ (.*) in [\d.]+s/.exec(output)?.[1];
  if (py) { const n = k => +((new RegExp(`(\\d+) ${k}`).exec(py) || [])[1] || 0); return { pass: n('passed'), fail: n('failed'), skipped: n('skipped') }; }
  return null;
}
function testsSummary(t) {
  if (!t) return 'sin pruebas';
  if (t.skipped) return `pruebas no ejecutadas: ${t.skipped}`;
  if (t.none) return `pruebas no ejecutadas: ${t.none}`;
  const n = t.counts ? ` (${t.counts.pass}/${t.counts.fail}/${t.counts.skipped})` : '';
  return `${t.command} → ${t.exit}${n}`;
}
const fileHash = file => { try { const st = fs.statSync(file); if (!st.isFile()) return 'no es archivo'; if (st.size > 5 * 1024 * 1024) return `grande:${st.size}:${Math.round(st.mtimeMs)}`; return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return 'borrado'; } };
// Estado de git que se puede comprobar después: rama, HEAD y huellas de lo no confirmado (nunca contenidos).
function gitState(skip = []) {
  if (!isGit()) return null;
  const run = (a, raw) => { try { const o = execSync(`git ${a}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); return raw ? o : o.trim(); } catch { return ''; } };
  // Sin trim: la primera línea de --porcelain empieza con espacio (« M archivo»).
  const dirty = run('status --porcelain --untracked-files=all', true).split('\n').filter(Boolean)
    .map(l => l.slice(3).replace(/^"|"$/g, '').split(' -> ').at(-1))
    .filter(f => !f.startsWith('.agent-team/') && f !== 'docs/TEAM_PLAN.md' && !skip.includes(f)).slice(0, 200)
    .map(f => ({ path: f, sha256: fileHash(path.join(ROOT, f)) }));
  return { branch: run('rev-parse --abbrev-ref HEAD'), head: run('rev-parse HEAD'), dirty };
}
function handoffOf(c) {
  const m = HANDOFF_RE.exec(sectionBody(c.text, 8) || '');
  if (!m) return null;
  try { return JSON.parse(m[1].replace(/\\u002d\\u002d/g, '--')); } catch { return null; }
}
function checkpointOf(c) {
  try { return JSON.parse(fs.readFileSync(path.join(CHECKPOINTS, `${c.id}.json`), 'utf8')); } catch { return null; }
}
function handoffData(c, { by, reason, tests }) {
  const v = activityTasks(c);
  const open = (sectionBody(c.text, 9) || '').split('\n').filter(l => /\?\s*(→\s*)?$/.test(l.trim())).length;
  const runs = readRuns().filter(r => r.change === c.id);
  const lastRun = runs.find(r => r.kind !== 'sesión');
  const lastSession = runs.find(r => r.kind === 'sesión');
  let context = null;
  try { const k = contextCheck(c); context = { ok: !k.errors.length, errors: k.errors.length }; } catch { /* sin contexto */ }
  const version = approvalOf(c);
  return {
    v: 1, at: new Date().toISOString(), by: by || 'agente', reason: reason || null, change: c.id, state: c.state, ...stageOf(c),
    version: { approved: version.approved, current: version.current },
    git: gitState([rel(c.file), rel(timelinePath(c))]),
    tasks: { done: v.filter(t => t.done).map(t => t.id), pending: v.filter(t => !t.done).map(t => t.id) },
    questions: open, deviations: (c.text.match(/DESVIACIÓN:/g) || []).length, context,
    lastRun: lastRun ? { kind: lastRun.kind, state: lastRun.state, at: lastRun.startedAt } : null,
    lastSession: lastSession ? { tool: lastSession.tool, state: lastSession.state, at: lastSession.lastBeatAt } : null,
    tests: tests || null, next: nextStep(c) || 'nada; está terminado',
  };
}
function activityTasks(c) {
  return [...(sectionBody(c.text, 7) || '').replace(/<!--[\s\S]*?-->/g, '').matchAll(/^- \[([ xX])\] (T\d+)\b/gm)].map(m => ({ id: m[2], done: m[1] !== ' ' }));
}
// Guarda el relevo en §8: una línea por relevo y un solo bloque de datos (el último).
function writeHandoff(c, opts) {
  if (sectionBody(c.text, 8) === null) throw new Error('Falta §8 para guardar el relevo.');
  const data = handoffData(c, opts);
  const block = `<!-- team:handoff ${JSON.stringify(data).replace(/--/g, '\\u002d\\u002d')} -->\n`;
  const line = `- ${data.at} — Relevo (${data.by}${data.reason ? `: ${data.reason.replace(/[\r\n]+/g, ' ')}` : ''}): siguiente ${data.next} · HEAD ${(data.git?.head || '—').slice(0, 7)} · ${data.git?.dirty.length ?? 0} archivo(s) sin confirmar · ${testsSummary(data.tests)}\n`;
  let text = c.text.replace(HANDOFF_RE, '');
  text = text.replace(/(^## 8\.[^\n]*\n)([\s\S]*?)(?=^## \d+\.|$(?![\s\S]))/m, (_, head, body) => head + body.trimEnd() + '\n' + line + block + '\n');
  const lock = path.join(c.dir, '.activity.lock');
  const temporary = path.join(c.dir, `.handoff-${crypto.randomUUID()}.tmp`);
  let fd;
  try {
    try { fd = fs.openSync(lock, 'wx'); } catch (e) { if (e.code === 'EEXIST') throw new Error('Otro registro está guardándose en el cambio. Reintenta.'); throw e; }
    if (fs.readFileSync(c.file, 'utf8') !== c.text) throw new Error('El cambio se modificó mientras se preparaba el relevo. Reintenta.');
    fs.writeFileSync(temporary, text, { flag: 'wx' });
    fs.renameSync(temporary, c.file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    if (fd !== undefined) { fs.closeSync(fd); fs.rmSync(lock, { force: true }); }
  }
  return data;
}
function handoffCommand(args) {
  const c = find(args.find(isChangeRef));
  if (!['Aprobado', 'En desarrollo', 'En verificación'].includes(c.state)) fail(`${c.id} está en "${c.state}"; el relevo es para cambios Aprobados, En desarrollo o En verificación.`);
  const si = args.indexOf('--skip-tests');
  let tests;
  if (si !== -1) {
    const why = (args[si + 1] || '').trim();
    if (!why || why.startsWith('--')) fail('Uso: handoff CHG-ID --skip-tests "motivo"');
    tests = { skipped: why.slice(0, 200) };
  } else {
    const cmdline = loadConfig().testCommand || ((/Comando para verificar:\s*`?([^`\n]+?)`?\s*$/m.exec(sectionBody(c.text, 5) || '') || [])[1] || '').trim();
    if (!cmdline || /^no aplica/i.test(cmdline)) tests = { none: 'sin comando de pruebas en §5 ni en .claude/team.json' };
    else {
      if (!args.includes('--json')) out(`Ejecutando pruebas: ${cmdline}…`);
      const t = runTests(cmdline, +process.env.TEAM_HANDOFF_TIMEOUT || 600000);
      tests = { command: cmdline, exit: t.timedOut ? 124 : t.status, counts: testCounts(t.output), at: new Date().toISOString(), ms: t.ms, ...(t.timedOut ? { timedOut: true } : {}) };
    }
  }
  const by = process.env.TEAM_ACTOR === 'panel' ? 'panel' : (args[args.indexOf('--by') + 1] && args.includes('--by') ? args[args.indexOf('--by') + 1].slice(0, 40) : 'agente');
  const data = writeHandoff(c, { by, tests });
  saveTimelineAfterTransition(c.id);
  if (args.includes('--json')) { out(JSON.stringify(data)); return; }
  out(`✔ Relevo de ${c.id} guardado en §8 · ${testsSummary(data.tests)}`);
  out(`  Siguiente: ${data.next} · HEAD ${(data.git?.head || '—').slice(0, 7)} · ${data.git?.dirty.length ?? 0} archivo(s) sin confirmar`);
  out(`  Para retomar en otra sesión o herramienta: team resume ${c.id}`);
}
// Compara el relevo (o el punto ligero) con el repo actual; sin ninguno, reconstruye el estado.
function resumeData(c) {
  const full = handoffOf(c), light = checkpointOf(c);
  const base = [full && { ...full, kind: 'relevo' }, light && { ...light, kind: 'punto ligero' }].filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
  const generated = rel(timelinePath(c));
  const now = gitState([rel(c.file), generated]);
  const checks = [];
  const add = (ok, label, detail) => checks.push({ ok, label, detail });
  const run = a => { try { return execSync(`git ${a}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const version = approvalOf(c);
  if (base?.git && now) {
    if (base.git.head === now.head) add(true, 'HEAD', now.head.slice(0, 7));
    else if (run(`cat-file -e ${base.git.head}^{commit}`) === null) add(false, 'HEAD', `el commit del relevo (${base.git.head.slice(0, 7)}) no existe en este repositorio`);
    else { const nuevos = (run(`log --oneline ${base.git.head}..HEAD`) || '').split('\n').filter(Boolean); add(false, 'HEAD', `${nuevos.length} commit(s) nuevo(s)${nuevos.length ? ` (${nuevos.slice(0, 5).map(l => l.split(' ')[0]).join(', ')})` : ''}`); }
    if (base.git.branch !== now.branch) add(false, 'Rama', `${base.git.branch} → ${now.branch}`);
    const antes = new Map(base.git.dirty.filter(f => f.path !== generated).map(f => [f.path, f.sha256]));
    const ahora = new Map(now.dirty.map(f => [f.path, f.sha256]));
    for (const [f, h] of antes) {
      const actual = ahora.get(f) ?? fileHash(path.join(ROOT, f));
      if (actual === h) add(true, f, ahora.has(f) ? 'sin cambios desde el relevo' : 'confirmado sin cambios desde el relevo');
      else add(false, f, actual === 'borrado' ? 'borrado después del relevo' : ahora.has(f) ? 'modificado después del relevo' : 'confirmado o revertido después del relevo');
    }
    for (const f of now.dirty.filter(x => !antes.has(x.path))) add(false, f.path, 'nuevo cambio sin confirmar después del relevo');
  }
  if (base?.version) add(base.version.current === version.current, 'Versión de la especificación', base.version.current === version.current ? version.current.slice(0, 12) : `${base.version.current.slice(0, 12)} → ${version.current.slice(0, 12)}`);
  if (base?.state) add(base.state === c.state, 'Estado', base.state === c.state ? c.state : `${base.state} → ${c.state}`);
  const tasks = activityTasks(c);
  if (base?.tasks) { const hechas = tasks.filter(t => t.done).map(t => t.id); add(JSON.stringify(hechas) === JSON.stringify(base.tasks.done), 'Tareas hechas', hechas.join(', ') || 'ninguna'); }
  const open = (sectionBody(c.text, 9) || '').split('\n').filter(l => /\?\s*(→\s*)?$/.test(l.trim())).length;
  const runs = readRuns().filter(r => r.change === c.id);
  return {
    change: c.id, title: c.title, state: c.state, ...stageOf(c),
    base: base ? { kind: base.kind, at: base.at, by: base.by || base.source || null, reason: base.reason || null } : null,
    reconstructed: !base || base.kind !== 'relevo',
    tests: base?.tests || null, testsSummary: base?.tests ? testsSummary(base.tests) : 'pruebas no ejecutadas: ejecútalas antes de seguir',
    checks, consistent: checks.every(x => x.ok),
    git: now ? { branch: now.branch, head: now.head, dirty: now.dirty.map(f => f.path) } : null,
    recentCommits: !base && now ? (run('log --oneline -5') || '').split('\n').filter(Boolean) : [],
    tasks: { done: tasks.filter(t => t.done).map(t => t.id), pending: tasks.filter(t => !t.done).map(t => t.id) }, questions: open,
    lastSession: runs.find(r => r.kind === 'sesión') || null, lastRun: runs.find(r => r.kind !== 'sesión') || null,
    next: nextStep(c) || 'nada; está terminado',
  };
}
function resumeCommand(args) {
  const c = find(args.find(isChangeRef));
  const r = resumeData(c);
  if (args.includes('--json')) { out(JSON.stringify(r)); return; }
  const fecha = iso => iso ? iso.replace('T', ' ').slice(0, 16) : '';
  if (!r.base) out(`Sin relevo: estado reconstruido de ${r.change} (${r.state}) · reconstruido, sin pruebas`);
  else out(`${r.base.kind === 'relevo' ? 'Relevo' : 'Punto ligero'} del ${fecha(r.base.at)}${r.base.by ? ` (${r.base.by})` : ''} · ${r.change} ${r.state}${r.reconstructed ? ' · reconstruido, sin pruebas' : ''}`);
  if (r.base?.reason) out(`Motivo: ${r.base.reason}`);
  r.checks.forEach(x => out(`${x.ok ? '✔ Coincide' : '✖ Cambió  '}  ${x.label}: ${x.detail}`));
  if (!r.base) {
    if (r.git) out(`Archivos sin confirmar: ${r.git.dirty.join(', ') || 'ninguno'}`);
    if (r.recentCommits.length) out(`Últimos commits:\n  ${r.recentCommits.join('\n  ')}`);
  }
  out(`Tareas: ${r.tasks.done.join(', ') || 'ninguna'} hechas · pendientes ${r.tasks.pending.join(', ') || 'ninguna'} · preguntas abiertas: ${r.questions}`);
  if (r.lastSession) out(`Última sesión: ${r.lastSession.tool} · ${r.lastSession.state}`);
  out(`Pruebas del relevo: ${r.testsSummary}. Vuelve a ejecutarlas antes de seguir.`);
  out(`Siguiente: ${r.next}`);
}

function stopLoop(c, reason, hint) {
  const fresh = find(c.id);
  fs.writeFileSync(fresh.file, addHistory(fresh.text, `Loop detenido: ${reason}`));
  // CHG-054: el loop deja un relevo para retomar, con la última prueba que ya obtuvo (sin volver a correrla).
  try { const relevo = writeHandoff(find(c.id), { by: 'loop', reason, tests: LAST_TEST || { none: 'el loop no llegó a ejecutar pruebas' } }); out(`↳ Relevo guardado en §8 (siguiente: ${relevo.next}). Para retomar: team resume ${c.id}`); } catch (e) { out(`⚠ No se pudo guardar el relevo: ${e.message}`); }
  out(`\n⛔ Loop detenido: ${reason}`);
  if (hint) out(hint);
  out('Revisa los cambios sin confirmar con "git status" / "git diff --cached". Para descartar el intento actual: git reset --hard HEAD');
  process.exit(2);
}
function loop(idArg, flags) {
  const cfg = loadConfig();
  let c = find(idArg);
  if (!isGit()) fail('team loop necesita git (rama y commit por tarea para poder deshacer).');
  if (!['S', 'M'].includes(c.level)) fail(`team loop es para niveles S y M (este es ${c.level}). ${c.level === 'XS' ? 'Un XS se hace directo.' : 'Divide el L en varios M.'}`);
  if (flags.dryRun) {
    if (!['Aprobado', 'En desarrollo'].includes(c.state)) fail(`${c.id} está en "${c.state}"; el loop necesita Aprobado o En desarrollo.`);
    const ts = devTasks(c).filter(t => !t.done); const first = !devTasks(c).some(t => t.done);
    out(`(dry-run) ${c.id} · nivel ${c.level} · rama chg/${c.name.replace(/^CHG-/i, '').toLowerCase()} · ${first ? 'bala trazadora: solo ' + (ts[0] || {}).id : 'lote: ' + ts.slice(0, +(flags.batch || cfg.batch)).map(t => t.id).join(', ')}`);
    ts.slice(0, first ? 1 : +(flags.batch || cfg.batch)).forEach(t => out(`\n--- prompt ${t.id} ---\n${taskPrompt(c, t.id)}`));
    out('\n(dry-run: no se ejecutó ni se modificó nada)');
    return;
  }
  if (c.state === 'Aprobado') { execSync(`node "${SELF}" start ${c.id}`, { cwd: ROOT, stdio: 'inherit' }); c = find(c.id); }
  startRun('loop', c.id, cfg);
  if (c.state !== 'En desarrollo') fail(`${c.id} está en "${c.state}"; el loop necesita Aprobado o En desarrollo.`);

  const dirty = git(['status', '--porcelain'], { raw: true }).split('\n').filter(Boolean).map(l => l.slice(3).replace(/^"|"$/g, '')).filter(f => !f.startsWith('docs/') && !f.startsWith('.claude/') && !['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].includes(f));
  if (dirty.length) fail(`Hay cambios sin confirmar fuera de docs/: ${dirty.slice(0, 5).join(', ')}. Haz commit o stash antes del loop.`);

  const branch = `chg/${c.name.replace(/^CHG-/i, '').toLowerCase()}`;
  const current = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (current !== branch) {
    const exists = git(['branch', '--list', branch]);
    git(['checkout', ...(exists ? [] : ['-b']), branch]);
    out(`↳ Rama ${branch}`);
  }
  git(['add', '-A']);
  if (git(['diff', '--cached', '--name-only'])) git(['commit', '-q', '-m', `${c.id}: especificación y estado`]);

  const testCmd = cfg.testCommand || ((/Comando para verificar:\s*`?([^`\n]+?)`?\s*$/m.exec(sectionBody(c.text, 5) || '') || [])[1] || '').trim();
  if (!testCmd || /no aplica/i.test(testCmd)) fail('No hay comando de verificación. Defínelo en §5 ("Comando para verificar: …") o en "testCommand" de .claude/team.json. Sin verificación automática no hay loop.');

  let tasks = devTasks(c).filter(t => !t.done);
  if (!tasks.length) { out('No quedan tareas de developer.'); }
  const anyDone = devTasks(c).some(t => t.done);
  const tracer = !anyDone;
  const batch = tracer ? 1 : Math.max(1, +(flags.batch || cfg.batch));
  tasks = tasks.slice(0, batch);
  const maxTries = Math.max(1, +(flags.tries || cfg.maxTries));
  const maxDiff = (cfg.maxDiffLines || {})[c.level] || 1000;

  out(`\n▶ team loop ${c.id} · nivel ${c.level} · verificación: ${testCmd}`);
  out(tracer ? '  Bala trazadora: solo la primera tarea; luego revisas tú.' : `  Lote: ${tasks.map(t => t.id).join(', ')} · intentos por tarea: ${maxTries} · diff máx.: ${maxDiff} líneas`);
  c = find(c.id); fs.writeFileSync(c.file, addHistory(c.text, `Loop iniciado (${tracer ? 'bala trazadora' : 'lote ' + tasks.map(t => t.id).join(', ')})`));

  for (const task of tasks) {
    out(`\n━━ ${task.id} · ${task.line.split('—')[0].replace(/^T\d+\s*·\s*/, '').trim()}`);
    let extra = '', lastFp = null;
    for (let attempt = 1; attempt <= maxTries; attempt++) {
      out(`  intento ${attempt}/${maxTries}…`);
      progressRun(`${task.id} intento ${attempt}`);
      const before = find(c.id).text;
      const code = runAgent(cfg, taskPrompt(c, task.id, extra));
      if (code !== 0) stopLoop(c, `el agente terminó con código ${code} en ${task.id}`);
      c = find(c.id);
      const newText = c.text.slice(0) ;
      if (/^.*DESVIACIÓN:/m.test(newText) && (newText.match(/DESVIACIÓN:/g) || []).length > (before.match(/DESVIACIÓN:/g) || []).length)
        stopLoop(c, `el agente reportó una desviación de la spec en ${task.id}`, 'Lee la línea "DESVIACIÓN:" en §9, corrige la spec con /team y vuelve a ejecutar el loop.');
      const { names, lines } = changedFiles();
      const code_ = names.filter(f => !f.startsWith('docs/'));
      if (!code_.length) stopLoop(c, `${task.id} no produjo cambios de código`);
      const allowed = allowedPaths(c, task.line);
      if (allowed.length) {
        const bad = outOfScope(names, allowed);
        if (bad.length) stopLoop(c, `${task.id} tocó archivos fuera del alcance: ${bad.slice(0, 5).join(', ')}`, `Permitidos por la spec: ${allowed.join(', ')}`);
      } else out('  ⚠ La spec no lista archivos (§4 o "Archivos:" en la tarea): sin control de alcance.');
      if (lines > maxDiff) stopLoop(c, `el cambio acumulado es de ${lines} líneas (máx. ${maxDiff} para nivel ${c.level})`, 'Puede que la spec sea más grande de lo previsto: divídela o sube el límite en .claude/team.json.');
      out(`  verificando: ${testCmd}`);
      const t = runTests(testCmd);
      LAST_TEST = { command: testCmd, exit: t.status, counts: testCounts(t.output), at: new Date().toISOString(), ms: t.ms };
      if (t.ok) {
        c = find(c.id);
        let text = c.text;
        text = markTaskDone(text, task.id);
        text = addHistory(text, `Loop: ${task.id} hecho en ${attempt} intento(s), verificación OK`);
        fs.writeFileSync(c.file, text);
        git(['add', '-A']); git(['commit', '-q', '-m', `${c.id} ${task.id}: ${task.line.split('—')[0].replace(/^T\d+\s*·\s*/, '').trim()}`]);
        out(`  ✔ ${task.id} verificado y confirmado (commit).`);
        break;
      }
      const fp = fingerprint(t.output);
      if (fp === lastFp) stopLoop(c, `el mismo error se repitió en ${task.id}`, lastLines(t.output, 25));
      if (attempt === maxTries) stopLoop(c, `${task.id} no pasó la verificación tras ${maxTries} intentos`, lastLines(t.output, 25));
      lastFp = fp;
      extra = `\n\nEl intento anterior falló la verificación (${testCmd}). Corrige SOLO lo necesario para ${task.id}. Salida:\n${lastLines(t.output)}`;
    }
  }

  c = find(c.id);
  const pending = devTasks(c).filter(t => !t.done);
  if (tracer && pending.length) {
    out(`\n⏸ Bala trazadora lista. Revisa ${tasks[0].id} funcionando (guíate por §0). Si va bien: team loop ${c.id}`);
    out(`  Si va mal: git reset --hard HEAD~1, corrige la spec con /team y repite.`);
  } else if (pending.length) {
    out(`\n⏸ Lote terminado. Pendientes: ${pending.map(t => t.id).join(', ')}. Revisa y continúa con: team loop ${c.id}`);
  } else {
    out('\n✔ Todas las tareas de developer están hechas.');
    execSync(`node "${SELF}" verify ${c.id}`, { cwd: ROOT, stdio: 'inherit' });
    out(`  Demo: sigue §0 "En palabras simples". Rama: ${git(['rev-parse', '--abbrev-ref', 'HEAD'])}`);
  }
}

// ---------- ayuda ----------
const HELP = {
  compatibility: ['compatibility [status|preview|accept --proposal TOKEN] [--json]', 'Revisa la ruta predeterminada Team y detecta OpenSpec. preview muestra archivos, diff y avisos sin escribir. accept aplica exactamente la propuesta revisada; exige CHG En desarrollo si hay cambios. Conserva instrucciones externas y avisa de posibles contradicciones.', 'team compatibility preview'],
  context:  ['context [DOCUMENT#section ...] [--index] [--json] [--known HASH,HASH] | context record CHG-ID [DOCUMENT#section ...] | context evidence|review CHG-ID selector "referencia y resultado" | context check CHG-ID [--json]', 'Carga reglas comunes y secciones literales de docs/ con hashes SHA-256. --index muestra hashes sin contenido; --known omite cuerpos ya leídos solo si su hash actual coincide. Sin marcas se carga el documento completo. record guarda selección acumulativa en §8; evidence registra comprobación y borra su revisión previa; review registra contraste QA En verificación. check detecta cambios, evidencia ausente y revisión pendiente. No configura caché ni certifica cumplimiento semántico.', 'node .claude/team.mjs context ARCHITECTURE --json'],
  activity: ['activity list|session|report CHG-ID [--json]', 'Seguimiento por sesión en §8. session: --role developer --tool Codex. report: --session ID --task T1 --state "En curso" --message "Avance". Terminada exige --verification "Resultado correcto". --actor "Nombre" identifica un reporte humano; --hash HASH evita guardar sobre una versión distinta. list devuelve sesiones, tareas e historial. No cambia el estado del CHG.', 'node .claude/team.mjs activity session CHG-047 --role developer --tool Codex --json'],
  init:     ['init', 'Instala el equipo en este repo: docs/backlog/, TEAM_PLAN.md (roadmap; el estado se ve con plan), TEAM_MODELS.md, bloque en CLAUDE.md/AGENTS.md/GEMINI.md, hook de guardia (Claude Code) y .claude/team.json. Seguro de repetir: no pisa lo existente.', 'node .claude/team.mjs init'],
  status:   ['status [--all] [--json]', 'Tablero de cambios por carpeta con nivel, estado y avance. --all incluye archived/. --json entrega todos los datos sin modificar nada.', 'node .claude/team.mjs status'],
  next:     ['next [CHG-ID]', 'Qué sigue en cada cambio activo y quién lo hace.', 'team next'],
  show:     ['show CHG-ID', 'Resumen de un cambio y sus tareas pendientes. El ID se puede abreviar con su clave (meals-create-button), su clave con sufijo o solo el sufijo si es único (k7); los legados aceptan su número (58) y, si se migraron, su ID anterior.', 'node .claude/team.mjs show meals-create-button'],
  plan:     ['plan [--all] [--json]', 'Plan del equipo calculado al vuelo desde cada CHANGE.md: ID, nivel, título, estado, tareas, «Depende de» y autor, con aviso de dependencias sin cerrar. --all incluye cerrados y archivados. No escribe nada: docs/TEAM_PLAN.md queda para el roadmap que escribe la persona.', 'node .claude/team.mjs plan'],
  migrate:  ['migrate [--dry-run] [--json]', 'Convierte los cambios abiertos (to-do/, in-progress/) con numeración antigua CHG-NNN al ID nuevo CHG-AAAA-MM-DD-CLAVE-xx (fecha de creación, clave tomada del nombre de la carpeta), de forma determinista: dos ramas que migran por separado producen el mismo resultado. Conserva el anterior como «ID anterior» (sigue sirviendo para buscar) y no toca cerrados ni archivados. Quita la tabla generada de docs/TEAM_PLAN.md. Repetirlo no cambia nada; team update lo ejecuta solo.', 'node .claude/team.mjs migrate --dry-run'],
  quick:    ['quick "título" [--key MODULO-FUNCION] [--model perfil] [--depends ID,ID]', 'XS: cambio trivial (texto, color, botón). Queda aprobado y En desarrollo al instante; luego "close".', 'node .claude/team.mjs quick "Cambiar texto del botón Guardar"'],
  new:      ['new "título" [--level S|M|L] [--key MODULO-FUNCION] [--model perfil] [--depends ID,ID]', 'Crea un CHG en to-do/ (Borrador) con la plantilla del nivel. Por defecto M. El ID es CHG-AAAA-MM-DD-CLAVE-xx: fecha, clave del módulo y la función en mayúsculas (--key MEALS-CREATE-BUTTON; sin --key se toma del título) y 2 caracteres al azar. No depende de una numeración compartida, así que dos ramas nunca obtienen el mismo. Anota el autor (git config user.name) y las dependencias.', 'node .claude/team.mjs new "Botón crear en comidas" --key MEALS-CREATE-BUTTON --level S'],
  level:    ['level CHG-ID S|M|L', 'Cambia el nivel de un CHG en Borrador. Si ya está Aprobado, primero pide ajustes con revise.', 'node .claude/team.mjs level 4 M'],
  validate: ['validate [CHG-ID]', 'Revisa estructura, estado/carpeta, tareas y preguntas abiertas; un Borrador se revisa con las reglas de approve. Sin ID revisa todos.', 'node .claude/team.mjs validate 3'],
  critique: ['critique CHG-ID [--dry-run]', 'Opcional: un agente crítico revisa la spec y escribe preguntas en §9. "approve" queda bloqueado hasta que las respondas.', 'node .claude/team.mjs critique 3'],
  handoff:  ['handoff CHG-ID [--skip-tests "motivo"] [--by herramienta] [--json]', 'Prepara el relevo antes de cambiar de sesión o de herramienta: ejecuta las pruebas (§5 o testCommand) y guarda en §8 rama, HEAD, huellas de los archivos sin confirmar, tareas, preguntas y siguiente paso. Sin contenidos ni salidas. --skip-tests exige motivo y nunca cuenta como verificado.', 'node .claude/team.mjs handoff 54'],
  resume:   ['resume CHG-ID [--json]', 'Retoma un cambio: compara el último relevo (o el punto ligero que deja el arnés al final de cada turno) con el repositorio actual y dice qué coincide y qué cambió. Sin ninguno, reconstruye el estado. No gasta tokens: lo puede ejecutar la persona o la herramienta nueva.', 'node .claude/team.mjs resume 54'],
  beat:     ['beat [--tool nombre] [--state trabajando|esperando|fin] [--session ID] [--json]', 'Para herramientas sin hooks (Codex, Gemini, Cowork): el agente avisa que trabaja, espera tu respuesta o terminó. Sin --session crea una sesión y devuelve su id. Se muestra como «reportado por el agente»; en Claude Code lo hace solo el arnés (hook team-beat).', 'node .claude/team.mjs beat --tool Codex'],
  runs:     ['runs [CHG-ID] [--all] [--json]', 'Ejecuciones que lanzó Team (loop, critique, lessons --from-commits, también desde el panel) y sesiones de agentes (latido del arnés en Claude Code o team beat) con su estado real: En ejecución o Trabajando, Esperando tu respuesta, Sin señal, Interrumpida, Desconocida, Terminada, Fallida o Cerrada. Se guardan en .agent-team/runs/ (fuera de git), con PID y latido; nunca prompts ni salidas. Por defecto, las activas y las de los últimos 7 días.', 'node .claude/team.mjs runs CHG-052'],
  timeline: ['timeline CHG-ID [--all] [--save] --json', 'Línea del tiempo por roles. --all incluye las sesiones; --save guarda un resumen portátil y poda las sesiones antiguas cubiertas.', 'node .claude/team.mjs timeline CHG-052 --json'],
  proposal: ['proposal CHG-ID [--json]', 'Ficha de la propuesta para aprobarla: problema, alcance, decisiones, bocetos, impacto, criterios, pruebas y tareas, tomados del CHANGE.md. Dice si está lista para aprobar o qué falta, y compara la versión aprobada con la actual. No modifica nada.', 'node .claude/team.mjs proposal 3 --json'],
  approve:  ['approve CHG-ID [--reviewed clave=hash,…]', 'Compuerta 2: Borrador → Aprobado. Falla si hay secciones vacías, tareas sin "Hecho cuando" o preguntas sin responder. Registra la versión aprobada (hash de la especificación); si un Aprobado cambió, lo reaprueba. --reviewed (lo usa el panel) exige el hash actual de cada parte de proposal y anota «revisado por partes».', 'node .claude/team.mjs approve 3'],
  revise:   ['revise CHG-ID "qué ajustar" [--part clave]', 'Pide ajustes antes de iniciar: deja la pregunta abierta en §9 (bloquea approve hasta responderla con "→ decisión"). Un Aprobado vuelve a Borrador. --part la asocia a una parte de proposal (alcance, criterios…).', 'node .claude/team.mjs revise 3 "falta el estado vacío" --part alcance'],
  start:    ['start CHG-ID [--force]', 'Aprobado → in-progress/ En desarrollo. Falla si la especificación cambió después de aprobarse (reaprueba con approve). Desde aquí el hook permite editar código.', 'node .claude/team.mjs start 3'],
  loop:     ['loop CHG-ID [--batch N] [--tries N] [--dry-run]', 'Opcional: implementación automática con verificación: rama chg/…, un commit por tarea, bala trazadora (solo T1 la primera vez), reintentos con el error, y se detiene si sale del alcance, el diff crece demasiado, el error se repite o el agente reporta DESVIACIÓN. Solo S y M. Usa .claude/team.json.', 'node .claude/team.mjs loop 3 --dry-run'],
  verify:   ['verify CHG-ID', 'En desarrollo → En verificación. Exige las tareas de developer hechas, ejecuta las pruebas (§5 o testCommand) y solo avanza en verde; el resultado queda en §8. --skip-tests exige motivo, queda visible y nunca cuenta como verde.', 'node .claude/team.mjs verify 3'],
  agents:   ['agents [--json] · agents check NOMBRE [--probe]', 'Ejecutores conocidos (claude, codex, gemini, paseo): si están instalados, su versión y cuál usan agent y panelAgent de .claude/team.json. Ahí puedes poner un nombre ("codex"), un objeto ({"executor":"claude","model":"opus"}) o una lista de argumentos. check --probe hace una prueba mínima real y gasta uso del agente.', 'node .claude/team.mjs agents check codex'],
  eval:     ['eval [list] [--json] · eval run E-NNN|--all [--executor NOMBRE] [--json]', 'Escenarios de docs/evals/E-NNN-*.json que comprueban si los agentes respetan reglas y skills. run copia el proyecto a una carpeta temporal, ejecuta la instrucción con el agente real (gasta uso), revisa las comprobaciones (changed, unchanged, state, output, exit, command) y, si pasan y hay judge, pide un juicio de IA marcado como tal. El resultado queda en .agent-team/evals/ y nunca dice pasa si algo no se ejecutó.', 'node .claude/team.mjs eval run E-001'],
  flow:     ['flow CHG-ID [--json]', 'Qué se puede hacer con el cambio desde su estado actual: cada acción, si está permitida y, si no, por qué. Sale de la misma tabla que usan los comandos y el panel. No modifica nada.', 'node .claude/team.mjs flow 3'],
  scope:    ['scope check ruta [--json] · scope add CHG-ID ruta "motivo"', 'Alcance del cambio En desarrollo: los archivos de §4 y de las tareas, más pruebas, docs/ y los archivos de instrucciones. check dice si una ruta se puede editar (lo usa la guardia). add amplía el alcance y lo registra como DESVIACIÓN en §9.', 'node .claude/team.mjs scope add 3 src/extra.js "lo necesita el formulario"'],
  reopen:   ['reopen CHG-ID "motivo"', 'En verificación → En desarrollo (QA o el demo falló).', 'node .claude/team.mjs reopen 3 "el filtro ignora la zona horaria"'],
  close:    ['close CHG-ID [--force "motivo"] [--skip-tests "motivo"]', 'Compuerta 3: → done/ Cerrado. Exige todas las tareas hechas (XS cierra directo) y pruebas vigentes: si el código cambió desde verify, las vuelve a ejecutar y solo cierra en verde. --force: el usuario cierra un cambio que ya probó, desde Aprobado, En desarrollo o En verificación; marca las pendientes y guarda el motivo. Solo si el usuario lo pide.', 'node .claude/team.mjs close 3 --force "ya lo probé"'],
  archive:  ['archive CHG-ID "motivo"', '→ archived/ (Descartado o Archivado).', 'node .claude/team.mjs archive 5 "ya no se necesita"'],
  update:   ['update [--all] [--dry-run] [--yes [--accept-rules]]', 'Actualiza el CLI, la guardia y el bloque de reglas de este repo, o de todos los registrados con --all, y ejecuta team migrate (solo cambios abiertos con numeración antigua y la tabla de TEAM_PLAN.md; los cerrados no se tocan). Muestra antes qué cambiará y las novedades, pide confirmación y nunca hace commits. Si la versión cambia cómo se aprueba, se edita o se cierra («Qué cambia en tus reglas»), --yes no basta: la persona lo acepta con --accept-rules o respondiendo s.', 'team update --all --dry-run'],
  profile:  ['profile [--json] | profile set campo=valor …', 'Tu perfil personal (fuera de los repos): nombre, alias, rol, detalle (breve, normal o detallado), idioma y workspace (cli o cowork: dónde trabajas; con cowork el panel no pide terminal). Los agentes te llaman por tu alias y ajustan el detalle.', 'team profile set alias="Ed" rol="líder técnico" detalle=breve'],
  projects: ['projects [scan <carpeta> | remove <carpeta>]', 'Lista los proyectos registrados, detecta los de una carpeta o quita uno del registro.', 'team projects scan C:\\laragon\\www'],
  lessons:  ['lessons [--from-commits [desde] [--to ref] [--max N] [--dry-run]] | lessons migrate [--proposal token] | lessons evaluate L-NNN | lessons preview L-NNN [--action crear|fusionar|modificar|reemplazar] [--rule R-NNN] | lessons keep L-NNN R-NNN | lessons revert R-NNN --to N | lessons retire R-NNN "motivo" | lessons rules|show|check | lessons review-rules | lessons preview LSN-NNN|CHG-ID#n <destino> [--json] | lessons accept LSN-NNN|CHG-ID#n <destino> --proposal <token> [--apply] | lessons discard LSN-NNN|CHG-ID#n "motivo" | lessons --json', 'Lecciones por incorporar. Con registro (CHG-055, team lessons migrate): cada lección es L-NNN con origen y evidencia; evaluate la compara con IA contra las reglas vigentes (nueva, duplicada, amplía, contradice o reemplaza); preview y accept crean, fusionan, modifican o reemplazan reglas R-NNN con versión y marcador en su lineamiento; keep la conserva como evidencia; revert y retire cambian una regla sin perder su historia; check detecta reglas editadas a mano; review-rules busca duplicados y contradicciones. Sin registro: preview prepara regla, motivo, alcance y diff; no cambia el destino. accept exige el token del diff revisado, escribe y verifica antes de marcar; --apply es un alias compatible y no omite la revisión. Admite CHG y commits. Conflictos bloquean; cambios concurrentes exigen nueva propuesta. Destinos: docs/*.md, instrucciones, fuentes de skills del repo o backlog de rol (registra hallazgo, corrección mediante CHG). Una skill fuera de docs exige CHG En desarrollo; las compartidas se editan en su repo fuente. --from-commits compara commits con lineamientos e instrucciones y propone LSN-NNN; --json muestra el registro.', 'team lessons preview LSN-003 docs/ARCHITECTURE.md'],
  ui:       ['ui [--port N] [--browser] [--no-open]', 'Abre el panel en ventana de aplicación (Edge/Chrome); --browser usa una pestaña, --no-open solo inicia el servidor.', 'team ui'],
  help:     ['help [comando | flujo]', 'Esta ayuda. "help flujo" muestra qué usar según el tamaño de la tarea.', 'node .claude/team.mjs help loop'],
};
const FLOW = `Qué usar según la tarea
  XS  botón, texto, color      quick "…"  → implementar → close
  S   ajuste acotado            new "…" --level S → llenar → proposal (ficha) → approve → start → implementar → verify → close
  M   funcionalidad             /team (entrevista + roles) → proposal (ficha) → approve → start → implementar → verify → close
  L   iniciativa grande         dividir en varios M

Opcionales (tú decides cuándo):
  critique CHG   antes de approve: un crítico busca huecos en la spec
  loop CHG       en lugar de implementar a mano: automático, con frenos y un commit por tarea

Sin loop, implementas con /developer CHG-ID como siempre.`;
const canonicalRole = role => ({ 'dev-team-lead': 'team', 'dev-implementer': 'developer' })[role] || role;
function nextStep(c) {
  switch (c.state) {
    case 'Borrador': return `completar la spec y aprobar: team approve ${c.id}`;
    case 'Aprobado': return approvalOf(c).drift ? `reaprobar: la especificación cambió después de aprobarse (team approve ${c.id})` : `implementar: /developer ${c.id}`;
    case 'En desarrollo': {
      const t = c.tasks.find(x => x[1] === ' ');
      if (!t) return c.level === 'XS' ? `cerrar: team close ${c.id}` : `pasar a verificación: team verify ${c.id}`;
      const id = (/^(T\d+)/.exec(t[2]) || [])[1] || 'siguiente tarea';
      const resp = (/Resp:\s*([^—]+)/.exec(t[2]) || [])[1]?.trim() || 'sin responsable';
      return `${id} (${canonicalRole(resp)})`;
    }
    case 'En verificación': return `cerrar si ya lo probaste: team close ${c.id} (o volver a probar: /qa-tester ${c.id})`;
    default: return '';
  }
}
const ROLE_SECTIONS = { pm: 2, arquitectura: 4, qa: 5, docs: 6 };
const statusOf = body => saysNotApplicable(body) ? 'no aplica' : hasContent(body) ? 'aportó' : 'pendiente';
// Indica si la sección del rol tiene contenido, no si su skill se ejecutó.
function roleStatus(c, n) {
  const body = sectionBody(c.text, n);
  if (body === null) return REQUIRED[c.level].includes(n) ? 'pendiente' : 'no aplica';
  return statusOf(body.replace(/<!--[\s\S]*?-->/g, ''));
}
function roles(c) {
  const parts = designParts(c);
  const missing = REQUIRED[c.level].includes(3) ? 'pendiente' : 'no aplica';
  const r = Object.fromEntries(Object.entries(ROLE_SECTIONS).map(([k, n]) => [k, roleStatus(c, n)]));
  return { ...r, ux: parts?.ux != null ? statusOf(parts.ux) : parts ? 'no aplica' : missing, ui: parts?.ui ? statusOf(parts.ui) : parts ? 'no aplica' : missing, uxw: parts?.uxw ? statusOf(parts.uxw) : 'no aplica' };
}
// Lecciones de §9: "LECCIÓN(rol): texto", incorporada si termina en "→ docs/ARCHIVO"; "LECCIÓN: ninguna" las descarta.
const LESSON_LINE = /^.*?LECCI[ÓO]N(?:\(([^)]*)\))?:[ \t]*(.+?)[ \t]*\r?$/gm;
// CHG-055: también «→ R-NNN vN» y «→ evidencia de R-NNN» (decisiones del registro).
const LESSON_TARGET = /\s*→\s*((?:[^\s→]+\.md(?:#[\w-]+)?)|(?:R-\d{3,} v\d+)|(?:evidencia de R-\d{3,}))$/;
// Todas las lecciones declaradas en §9 (sin "ninguna"), numeradas en orden: CHG-ID#1, #2…
function chgLessons(c) {
  const clean = (sectionBody(c.text, 9) || '').replace(/<!--[\s\S]*?-->/g, '');
  return [...clean.matchAll(LESSON_LINE)].filter(m => !/^ninguna\b/i.test(m[2])).map((m, i) => {
    const discarded = (/\s*→\s*descartada:?\s*(.*)$/i.exec(m[2]) || [])[1];
    const target = discarded === undefined ? (LESSON_TARGET.exec(m[2]) || [])[1] || null : null;
    const text = m[2].replace(/\s*→\s*descartada\b.*$/i, '').replace(LESSON_TARGET, '');
    return { key: `${stableId(c)}#${i + 1}`, role: (m[1] || '').trim(), text, target, discarded: discarded === undefined ? null : discarded || '—' };
  });
}
function lessonsOf(c) {
  const clean = (sectionBody(c.text, 9) || '').replace(/<!--[\s\S]*?-->/g, '');
  const declared = [...clean.matchAll(LESSON_LINE)].length > 0;
  return { items: chgLessons(c).filter(l => l.discarded === null).map(({ role, text, target }) => ({ role, text, target })), declared };
}
function lessonsSummary(c) {
  const { items, declared } = lessonsOf(c);
  return { items, unreviewed: !declared && c.folder === 'done' };
}
const LSN_FILE = path.join(BK, 'LESSONS-FROM-COMMITS.md');
const LSN_RE = /^- (LSN-\d{3,}) · (.+?)[ \t]*\r?$/gm;
function commitLessons() {
  if (!fs.existsSync(LSN_FILE)) return [];
  return [...fs.readFileSync(LSN_FILE, 'utf8').matchAll(LSN_RE)].map(m => {
    const mark = /\s*→\s*(.+)$/.exec(m[2]);
    const decision = mark ? (/^descartada/.test(mark[1]) ? 'descartada' : 'incorporada') : 'pendiente';
    return { id: m[1], text: mark ? m[2].slice(0, mark.index) : m[2], decision, mark: mark ? mark[1] : null };
  });
}
function lsnHeader(last) {
  return `# Lecciones a partir de los commits\nÚltimo commit revisado: ${last}\n<!-- Lo genera "team lessons --from-commits". Revisa cada propuesta con "team lessons preview LSN-NNN docs/ARCHIVO.md" o "team lessons discard LSN-NNN 'motivo'". -->\n`;
}
const GUIDES = ['PRODUCT', 'ARCHITECTURE', 'UX-DESIGN', 'UI-DESIGN', 'UX-WRITING', 'SECURITY', 'PERFORMANCE', 'TESTING', 'DOCUMENTATION'];

// ---------- contexto literal por proyecto (sin caché del proveedor) ----------
const CONTEXT_REQUIRED = '<!-- team:context:required -->';
const CONTEXT_TRACKING = '<!-- team:context:tracking -->';
const CONTEXT_RECORD = /<!-- team:context:record\r?\n([\s\S]*?)\r?\n-->/g;
const contextHash = text => crypto.createHash('sha256').update(text).digest('hex');
const contextSize = text => [...text].length;
const contextSlug = title => title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';

function contextDocument(name) {
  const file = path.join(DOCS, `${name}.md`);
  if (fs.existsSync(DOCS) && fs.realpathSync(DOCS) !== path.join(fs.realpathSync(ROOT), 'docs')) throw new Error('docs/ no puede ser un enlace externo.');
  if (!fs.existsSync(file)) {
    if (fs.existsSync(DOCS) && fs.readdirSync(DOCS).includes(`${name}.md`)) throw new Error(`Enlace roto: docs/${name}.md`);
    return { path: `docs/${name}.md`, missing: true, sections: [] };
  }
  // No seguir enlaces a otro proyecto, incluso si la ruta aparente es docs/*.md.
  const root = fs.realpathSync(ROOT);
  const docs = path.join(root, 'docs');
  if (fs.realpathSync(DOCS) !== docs || fs.realpathSync(file) !== path.join(docs, `${name}.md`) || !fs.statSync(file).isFile())
    throw new Error(`Lineamiento fuera del proyecto o enlazado: docs/${name}.md`);
  const text = fs.readFileSync(file, 'utf8');
  const heads = [], marks = [];
  let fence = null;
  // Conservar offsets y CRLF originales. Encabezados/marcas dentro de código no son instrucciones.
  for (const m of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = m[0].replace(/\r?\n$/, '');
    if (!line && m.index === text.length) continue;
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence.char && f[1].length >= fence.length && !f[2].trim()) fence = null;
      continue;
    }
    if (f) { fence = { char: f[1][0], length: f[1].length }; continue; }
    const h = /^##[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (h) heads.push({ start: m.index, title: h[1] });
    if (line.trim() === CONTEXT_REQUIRED) marks.push(m.index);
    else if (/^\s*<!--\s*\/?team:context:required\b/.test(line)) throw new Error(`Marca de contexto inválida en docs/${name}.md. Usa ${CONTEXT_REQUIRED} dentro de una sección ##.`);
  }
  const usedIds = new Set();
  const spans = [{ start: 0, title: 'Introducción', id: 'intro' }, ...heads.map(h => {
    const base = `section-${contextSlug(h.title)}`;
    let id = base;
    for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}-${suffix}`;
    usedIds.add(id);
    return { ...h, id };
  })].filter((h, i, list) => i !== 0 || list[1]?.start !== 0);
  const sections = spans.map((h, i) => {
    const content = text.slice(h.start, spans[i + 1]?.start ?? text.length);
    return { id: h.id, title: h.title, required: h.id === 'intro' || marks.some(n => n >= h.start && n < (spans[i + 1]?.start ?? text.length)), hash: contextHash(content), chars: contextSize(content), content };
  });
  return { path: `docs/${name}.md`, missing: false, classified: marks.length > 0, hash: contextHash(text), chars: contextSize(text), content: text, sections };
}

function contextSelection(selectors = [], indexOnly = false, knownHashes = []) {
  const documents = GUIDES.map(contextDocument);
  const requested = new Map();
  for (const value of selectors) {
    const match = /^(?:docs\/)?([A-Z][A-Z-]*)(?:\.md)?(?:#([a-z0-9-]+))?$/.exec(value);
    if (!match || !GUIDES.includes(match[1])) throw new Error(`Selector inválido: ${value}. Usa un lineamiento del índice, sin rutas externas.`);
    const doc = documents.find(d => d.path === `docs/${match[1]}.md`);
    if (doc.missing) throw new Error(`Falta ${doc.path}; resuelve la información necesaria antes de continuar.`);
    if (match[2] && match[2] !== 'full' && !doc.sections.some(s => s.id === match[2])) throw new Error(`Sección desconocida: ${value}. Consulta team context --index.`);
    const set = requested.get(doc.path) || new Set();
    set.add(match[2] || 'full'); requested.set(doc.path, set);
  }
  const entries = [];
  for (const doc of documents.filter(d => !d.missing)) {
    const picks = requested.get(doc.path);
    if (!doc.classified || picks?.has('full')) {
      entries.push({ selector: `${doc.path}#full`, path: doc.path, section: 'full', hash: doc.hash, chars: doc.chars, content: doc.content });
    } else {
      for (const s of doc.sections.filter(s => s.required || picks?.has(s.id))) entries.push({ selector: `${doc.path}#${s.id}`, path: doc.path, section: s.id, hash: s.hash, chars: s.chars, content: s.content });
    }
  }
  const fullChars = documents.reduce((n, d) => n + (d.chars || 0), 0);
  const selectedChars = entries.reduce((n, e) => n + e.chars, 0);
  const reusedChars = entries.filter(e => knownHashes.includes(e.hash)).reduce((n, e) => n + e.chars, 0);
  const result = {
    version: 1, project: fs.realpathSync(ROOT),
    missing: documents.filter(d => d.missing).map(d => d.path),
    unclassified: documents.filter(d => !d.missing && !d.classified).map(d => d.path),
    documents: documents.map(({ content, sections, ...d }) => ({ ...d, sections: sections.map(({ content, ...s }) => s) })),
    entries: entries.map(({ content, ...e }) => knownHashes.includes(e.hash) ? { ...e, reused: true } : indexOnly ? e : { ...e, content }),
    metrics: { unit: 'Unicode code points', fullChars, selectedChars, savedChars: fullChars - selectedChars, reusedChars, emittedChars: indexOnly ? 0 : selectedChars - reusedChars },
  };
  return result;
}

function contextRecordOf(c) {
  const blocks = [...c.text.matchAll(CONTEXT_RECORD)];
  if (blocks.length > 1) throw new Error('El CHG tiene registros de contexto duplicados.');
  if (!blocks.length) return null;
  let record;
  try { record = JSON.parse(blocks[0][1]); } catch { throw new Error('Registro de contexto inválido en CHANGE.md.'); }
  if (!record || record.version !== 1 || !Array.isArray(record.selectors) || !record.selectors.every(s => typeof s === 'string') || !Array.isArray(record.entries) || !Array.isArray(record.missing) || record.entries.some(e => !e || typeof e.selector !== 'string' || typeof e.hash !== 'string')) throw new Error('Estructura del registro de contexto inválida.');
  return record;
}

function assertContextChange(c) {
  const expected = path.join(fs.realpathSync(ROOT), 'docs', 'backlog', c.folder, c.name);
  if (fs.realpathSync(c.dir) !== expected || fs.realpathSync(c.file) !== path.join(expected, 'CHANGE.md')) throw new Error('El CHG de contexto no puede estar enlazado fuera de su ubicación en el proyecto.');
}

function contextCheck(c, requireReview = true) {
  assertContextChange(c);
  const record = contextRecordOf(c);
  const tracked = c.text.includes(CONTEXT_TRACKING) || !!record;
  if (!record) {
    const empty = tracked && contextSelection([], true).entries.length === 0;
    return { tracked, errors: tracked && !empty ? ['Falta registrar el contexto: team context record ' + c.id] : [], warnings: empty ? ['No hay lineamientos para registrar. Resuelve con el usuario cualquier decisión necesaria; esto no certifica cumplimiento.'] : tracked ? [] : ['CHG anterior sin registro de contexto; compatibilidad conservada.'] };
  }
  const errors = [];
  if (record.project !== fs.realpathSync(ROOT) || record.change !== c.id) errors.push('El registro pertenece a otro proyecto o CHG.');
  const current = contextSelection(record.selectors, true);
  if (JSON.stringify(record.missing) !== JSON.stringify(current.missing)) errors.push('Cambió la disponibilidad de los lineamientos; vuelve a registrar y revisar el contexto.');
  if (record.entries.length !== current.entries.length || new Set(record.entries.map(e => e.selector)).size !== record.entries.length) errors.push('Cambió la selección o el núcleo obligatorio; vuelve a registrar el contexto.');
  for (const entry of current.entries) {
    const saved = record.entries.find(e => e.selector === entry.selector);
    if (!saved || saved.hash !== entry.hash) errors.push(`Contexto cambiado o sin registrar: ${entry.selector}`);
    else {
      if (typeof saved.evidence !== 'string' || !saved.evidence.trim()) errors.push(`Falta evidencia de implementación: ${entry.selector}`);
      if (requireReview && (typeof saved.review !== 'string' || !saved.review.trim())) errors.push(`Falta revisión QA: ${entry.selector}`);
    }
  }
  return { tracked, errors, warnings: current.missing.map(p => `Documento ausente: ${p}. QA debe decidir si es necesario para el alcance.`), metrics: current.metrics,
    entries: record.entries.map(e => ({ ...e, currentHash: current.entries.find(now => now.selector === e.selector)?.hash || null })) };
}

function contextGate(c, requireReview) {
  try {
    const check = contextCheck(c, requireReview);
    check.warnings.forEach(w => out(`⚠ ${w}`));
    if (check.errors.length) fail(check.errors.join('\n'));
  } catch (e) { fail(e.message); }
}

function writeContextRecord(c, record) {
  // Comparación optimista: no sobrescribir bitácoras de sesiones concurrentes.
  const block = '<!-- team:context:record\n' + JSON.stringify(record, null, 2).replace(/</g, '\\u003c').replace(/>/g, '\\u003e') + '\n-->';
  let text = c.text;
  if (contextRecordOf(c)) text = text.replace(CONTEXT_RECORD, () => block);
  else {
    if (!sectionBody(text, 8)) throw new Error('Falta §8 para registrar el contexto.');
    text = text.replace(/^## 8\.[^\n]*\n/m, m => m + '\n' + block + '\n');
  }
  const temporary = path.join(c.dir, `.context-${crypto.randomUUID()}.tmp`);
  // Compartir el bloqueo de escrituras de actividad: nunca perder un reporte.
  const lock = path.join(c.dir, '.activity.lock');
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
    if (fs.readFileSync(c.file, 'utf8') !== c.text) throw new Error('El CHG cambió durante la lectura; reintenta sin sobrescribirlo.');
    fs.writeFileSync(temporary, text, { flag: 'wx' });
    if (fs.readFileSync(c.file, 'utf8') !== c.text) throw new Error('El CHG cambió antes de guardar; reintenta sin sobrescribirlo.');
    fs.renameSync(temporary, c.file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    if (fd !== undefined) { fs.closeSync(fd); fs.unlinkSync(lock); }
  }
}

function clearContextReviews(c) {
  const record = contextRecordOf(c);
  if (!record) return c.text;
  record.entries.forEach(e => { e.review = ''; });
  const block = '<!-- team:context:record\n' + JSON.stringify(record, null, 2).replace(/</g, '\\u003c').replace(/>/g, '\\u003e') + '\n-->';
  return c.text.replace(CONTEXT_RECORD, () => block);
}

function contextCommand(args) {
  try {
    const json = args.includes('--json'), indexOnly = args.includes('--index');
    const knownAt = args.indexOf('--known');
    const knownHashes = knownAt === -1 ? [] : (args[knownAt + 1] || '').split(',');
    if (knownAt !== -1 && (args.lastIndexOf('--known') !== knownAt || knownHashes.some(h => !/^[a-f0-9]{64}$/.test(h)))) throw new Error('--known exige hashes SHA-256 separados por coma, obtenidos de texto ya leído en esta conversación.');
    const values = args.filter((a, i) => (knownAt === -1 || (i !== knownAt && i !== knownAt + 1)) && !['--json', '--index'].includes(a));
    if (values.some(v => v.startsWith('--'))) throw new Error('Opción de context desconocida; consulta team help context.');
    const operation = values[0];
    if (['record', 'evidence', 'review', 'check'].includes(operation)) {
      if (knownAt !== -1) throw new Error('--known solo se usa para consultar contexto; no cambia la evidencia registrada.');
      if (indexOnly) throw new Error('--index solo se usa para consultar contexto.');
      const c = find(values[1]);
      assertContextChange(c);
      if (operation === 'check') {
        if (values.length !== 2) throw new Error('Uso: context check CHG-ID [--json]');
        const result = contextCheck(c);
        if (json) out(JSON.stringify(result, null, 2));
        else {
          result.warnings.forEach(w => out(`⚠ ${w}`)); result.errors.forEach(e => out(`✖ ${e}`));
          for (const e of result.entries || []) out(`\n${e.selector} · SHA-256 ${e.hash}\n  Evidencia: ${e.evidence || 'pendiente'}\n  QA: ${e.review || 'pendiente'}`);
          if (!result.errors.length) out(`✔ ${c.id}: contexto vigente${result.tracked ? ' con evidencia y revisión QA declaradas (no certificación semántica automática)' : ' (anterior al protocolo)'}.`);
        }
        if (result.errors.length) process.exitCode = 1;
        return;
      }
      if (!['En desarrollo', 'En verificación'].includes(c.state)) throw new Error('El contexto solo se registra en un CHG En desarrollo o En verificación.');
      let record = contextRecordOf(c);
      if (record && (record.project !== fs.realpathSync(ROOT) || record.change !== c.id)) throw new Error('El registro pertenece a otro proyecto o CHG.');
      if (operation === 'record') {
        const selectors = [...new Set([...(record?.selectors || []), ...values.slice(2)])].sort();
        const selected = contextSelection(selectors, true);
        record = { version: 1, project: selected.project, change: c.id, selectors, missing: selected.missing,
          entries: selected.entries.map(({ selector, hash }) => {
            const old = record?.entries.find(e => e.selector === selector && e.hash === hash);
            return { selector, hash, evidence: old?.evidence || '', review: old?.review || '' };
          }) };
      } else {
        if (values.length !== 4 || !values[3].trim()) throw new Error(`Uso: context ${operation} CHG-ID selector "referencia y resultado"`);
        if (!record) throw new Error('Primero registra el contexto con context record.');
        if (operation === 'review' && c.state !== 'En verificación') throw new Error('QA registra su revisión cuando el CHG está En verificación.');
        const current = contextSelection(record.selectors, true);
        if (JSON.stringify(record.missing) !== JSON.stringify(current.missing) || current.entries.length !== record.entries.length || current.entries.some(e => !record.entries.some(r => r.selector === e.selector && r.hash === e.hash))) throw new Error('El contexto cambió; vuelve a registrar y revisar antes de aportar evidencia.');
        const entry = record.entries.find(e => e.selector === values[2]);
        if (!entry) throw new Error('El selector debe coincidir exactamente con una entrada registrada (team context --index --json).');
        if (operation === 'review') {
          if (!entry.evidence) throw new Error('Falta evidencia de implementación para revisar.');
          entry.review = values[3].trim();
        } else { entry.evidence = values[3].trim(); entry.review = ''; }
      }
      writeContextRecord(c, record);
      out(json ? JSON.stringify(record, null, 2) : `✔ Contexto de ${c.id}: ${operation}. ${record.entries.length} entradas. La evidencia debe ser contrastada por QA.`);
      return;
    }
    const result = contextSelection(values, indexOnly, knownHashes);
    if (json) { out(JSON.stringify(result, null, 2)); return; }
    out(`Contexto: ${result.project}`);
    for (const doc of result.documents) {
      if (doc.missing) { out(`⚠ Ausente: ${doc.path}`); continue; }
      out(`\n${doc.path} · SHA-256 ${doc.hash}${doc.classified ? '' : ' · SIN CLASIFICAR: se carga completo'}`);
      doc.sections.forEach(s => out(`  #${s.id} · ${s.required ? 'obligatoria' : 'por tarea'}${indexOnly ? ` · ${s.chars} caracteres · ${s.hash}` : ''}`));
    }
    out(`\nCaracteres Unicode: ${result.metrics.selectedChars} seleccionados / ${result.metrics.fullChars} completos; diferencia ${result.metrics.savedChars}. No estima tokens ni caché del proveedor.`);
    if (knownHashes.length) out(`Contenido reutilizado: ${result.metrics.reusedChars} caracteres; cuerpos enviados: ${result.metrics.emittedChars}.`);
    if (!indexOnly) for (const entry of result.entries) { out(`\n--- ${entry.selector} · SHA-256 ${entry.hash} ---`); if (entry.reused) out('Reutilizado de esta conversación: hash vigente; cuerpo omitido.'); else { process.stdout.write(entry.content); out(''); } }
  } catch (e) { fail(e.code === 'EEXIST' ? 'Otra sesión está guardando el CHG; reintenta.' : e.message); }
}
const SKIP_DIFF = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock)$|\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|zip|min\.js|map)$|(^|\/)(dist|build|vendor|node_modules)\//;
function commitsPackage(from, to, max) {
  let range = [to];
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) range = [`--since=${from}`, to];
  else if (from) range = [`${from}..${to}`];
  const hashes = git(['log', '--format=%H', `--max-count=${max}`, ...range]).split('\n').filter(Boolean).reverse();
  const allFiles = new Set(), haystack = [];
  const blocks = hashes.map(h => {
    const head = git(['show', '-s', '--format=%h · %ad · %an · %s', '--date=short', h]);
    const files = git(['show', '--format=', '--numstat', '--no-renames', h]).split('\n').filter(Boolean)
      .map(l => { const [a, d, f] = l.split('\t'); return { f, stat: a === '-' ? `${f} (binario)` : `${f} (+${a} −${d})` }; });
    const shown = files.filter(x => !SKIP_DIFF.test(x.f)).map(x => x.f);
    const diff = shown.length ? git(['show', '--format=', '--unified=1', '--no-renames', h, '--', ...shown], { raw: true }).split('\n') : [];
    const cut = diff.length > 80 ? diff.slice(0, 80).concat(`… (${diff.length - 80} líneas más omitidas)`) : diff;
    files.forEach(x => allFiles.add(x.f));
    haystack.push(head, cut.join('\n'));
    return `### ${head}\nArchivos: ${files.map(x => x.stat).join(', ')}\n\`\`\`diff\n${cut.join('\n').trim()}\n\`\`\``;
  });
  return { hashes, text: blocks.join('\n\n'), files: [...allFiles], haystack: haystack.join('\n') };
}
const SKILL_ROOTS = ['.claude/skills', '.agents/skills', 'skills'];
function listSkills() {
  const seen = new Map();
  for (const root of SKILL_ROOTS) {
    const dir = path.join(ROOT, root);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      const fm = (/^---\r?\n([\s\S]*?)\r?\n---/.exec(text) || [])[1] || '';
      const field = k => ((new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm) || [])[1] || '').trim().replace(/^["']|["']$/g, '');
      const skill = field('name') || name;
      if (!seen.has(skill)) seen.set(skill, { name: skill, description: field('description'), dir: `${root}/${name}`, file: `${root}/${name}/SKILL.md`, text });
    }
  }
  return [...seen.values()];
}
function relevantSkill(s, pkg) {
  if (pkg.files.some(f => f.startsWith(s.dir + '/'))) return true;
  if (!(s.name.length >= 4 || s.name.includes('-'))) return false;
  const esc = s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w-])${esc}($|[^\\w-])`).test(pkg.haystack);
}
const INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];
function agentInstructions() {
  const groups = [];
  for (const f of INSTRUCTION_FILES) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) continue;
    const body = fs.readFileSync(p, 'utf8').replace(TEAM_BLOCK_RE, '').replace(/\r\n/g, '\n').trim();
    if (!body) continue;
    const same = groups.find(g => g.body === body);
    if (same) same.files.push(f); else groups.push({ files: [f], body });
  }
  return groups.map(g => `## ${g.files.join(' = ')}\n${g.body}`).join('\n\n');
}
function fromCommitsPrompt(pkg, rangeLabel) {
  const guides = GUIDES.map(g => path.join(DOCS, g + '.md')).filter(f => fs.existsSync(f))
    .map(f => `## ${rel(f)}\n${fs.readFileSync(f, 'utf8')}`).join('\n\n') || '(No hay lineamientos en docs/.)';
  const discarded = commitLessons().filter(l => l.decision === 'descartada').map(l => `- ${l.text} → ${l.mark}`).join('\n') || '—';
  const skills = listSkills();
  const full = skills.filter(s => relevantSkill(s, pkg));
  const cap = t => { const l = t.split('\n'); return l.length > 300 ? l.slice(0, 300).join('\n') + `\n… (${l.length - 300} líneas más omitidas)` : t; };
  const index = skills.map(s => `- ${s.name} (${s.file}): ${s.description || '—'}`).join('\n') || '(El repo no tiene skills.)';
  const skillText = full.map(s => `## ${s.file}\n${cap(s.text)}`).join('\n\n') || '(Ninguna skill se modificó ni se mencionó en estos commits.)';
  return `Actúa como revisor de lineamientos. NO implementes nada y NO edites otro archivo que ${rel(LSN_FILE)}.
Compara lo que realmente se hizo en estos commits (${rangeLabel}) con los lineamientos, las instrucciones para agentes y las skills del proyecto. NO resumas los commits.
Propón una lección solo si:
- la práctica real contradice un lineamiento, una instrucción o una skill, revela algo que les falta o muestra que una regla no se usa o ya no sirve (tipos agregar, cambiar o quitar; destino: el lineamiento, CLAUDE.md/AGENTS.md/GEMINI.md o la ruta del SKILL.md);
- un commit viola una regla vigente que sigue siendo correcta (tipo corregir; destino: docs/backlog/<PRODUCT|ARCHITECTURE|UX-DESIGN|UI-DESIGN|UX-WRITING|SECURITY|PERFORMANCE|TESTING|DOCUMENTATION>.md). Nunca propongas editar código directamente.
Agrega al final de ${rel(LSN_FILE)} una línea por propuesta, sin ID (el CLI lo pone):
- LECCIÓN(<producto|ux|ui|uxw|seguridad|rendimiento|arquitectura|qa|docs>): <agregar|cambiar|quitar|corregir> — <texto concreto> (commits: <hash>, <hash>) · destino sugerido: <ruta>
Máximo 7, priorizadas. Si no hay nada importante, agrega "- LECCIÓN: ninguna".
No repitas propuestas ya descartadas:
${discarded}

# Lineamientos
${guides}

# Instrucciones para agentes
${agentInstructions() || '(No hay CLAUDE.md, AGENTS.md ni GEMINI.md con contenido propio.)'}

# Skills del repo (índice)
${index}

# Skills relevantes para estos commits (texto completo)
${skillText}

# Commits
${pkg.text}`;
}
function fromCommits(args) {
  if (!isGit()) fail('Este proyecto no es un repositorio git.');
  const opt = name => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
  const to = opt('--to') || 'HEAD';
  const max = parseInt(opt('--max') || '30', 10);
  if (!(max > 0)) fail('--max debe ser un número mayor que 0.');
  const valued = new Set(['--to', '--max']);
  const pos = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
  const existing = fs.existsSync(LSN_FILE) ? fs.readFileSync(LSN_FILE, 'utf8') : '';
  const last = (/^Último commit revisado:\s*(\S+)/m.exec(existing) || [])[1];
  const from = pos[0] || (last && last !== '—' ? last : null);
  const pkg = commitsPackage(from, to, max);
  if (!pkg.hashes.length) { out(`No hay commits nuevos${from ? ` desde ${from}` : ''}. Nada que revisar.`); return; }
  const count = pkg.hashes.length, first = pkg.hashes[0].slice(0, 7), lastShort = pkg.hashes.at(-1).slice(0, 7);
  const rangeLabel = count === 1 ? `${first}, 1 commit` : `${first}..${lastShort}, ${count} commits`;
  const prompt = fromCommitsPrompt(pkg, rangeLabel);
  if (args.includes('--dry-run')) { out(prompt); return; }
  fs.mkdirSync(BK, { recursive: true });
  fs.writeFileSync(LSN_FILE, (existing || lsnHeader('—')).replace(/\s*$/, '\n') + `\n## ${today()} · ${rangeLabel}\n`);
  const code = (() => { const cfgLessons = loadConfig(); startRun('lessons', null, cfgLessons); return runAgent(cfgLessons, prompt); })();
  if (code !== 0) {
    // Sin propuestas válidas: se deshace el encabezado de esta corrida para no dejarlo huérfano.
    if (existing) fs.writeFileSync(LSN_FILE, existing); else fs.rmSync(LSN_FILE, { force: true });
    fail(`El agente terminó con código ${code}. No se registró la corrida; vuelve a intentarlo.`);
  }
  let text = fs.readFileSync(LSN_FILE, 'utf8');
  let n = commitLessons().reduce((m, l) => Math.max(m, +l.id.slice(4)), 0);
  const added = [];
  text = text.replace(/^- (LECCI[ÓO]N(?:\([^)]*\))?:.*?)(\r?)$/gm, (m, line, cr) => {
    if (/^LECCI[ÓO]N:\s*ninguna/i.test(line)) return m;
    const id = `LSN-${String(++n).padStart(3, '0')}`; added.push(`${id} · ${line}`); return `- ${id} · ${line}${cr}`;
  });
  text = text.replace(/^Último commit revisado:.*$/m, `Último commit revisado: ${pkg.hashes.at(-1)}`);
  fs.writeFileSync(LSN_FILE, text);
  out(added.length ? `\nPropuestas (${rel(LSN_FILE)}):\n` + added.map(l => '  ' + l).join('\n') + '\n\nRevisa cada una: team lessons preview LSN-NNN docs/ARCHIVO.md · team lessons discard LSN-NNN "motivo"' : 'El agente no propuso lecciones.');
}
const BACKLOG_PREFIX = { PRODUCT: 'PRD', ARCHITECTURE: 'ARQ', 'UX-DESIGN': 'UX', 'UI-DESIGN': 'UI', 'UX-WRITING': 'UXW', SECURITY: 'SEC', PERFORMANCE: 'PERF', TESTING: 'QA', DOCUMENTATION: 'DOC' };
const BACKLOG_TARGET = /^docs\/backlog\/(PRODUCT|ARCHITECTURE|UX-DESIGN|UI-DESIGN|UX-WRITING|SECURITY|PERFORMANCE|TESTING|DOCUMENTATION)\.md$/;
function isLessonTarget(t) {
  return BACKLOG_TARGET.test(t) || (/^docs\/[^/]+\.md$/.test(t)) || INSTRUCTION_FILES.includes(t)
    || SKILL_ROOTS.some(r => t.startsWith(r + '/') && /^[^/]+\/SKILL\.md$/.test(t.slice(r.length + 1)));
}
// Propuestas revisables. La IA devuelve texto; solo el CLI escribe después de aceptar.
const PREVIEW_DIR = path.join(BK, '.lesson-previews');
const lessonHash = text => crypto.createHash('sha256').update(text).digest('hex');
function lessonPath(target) {
  if (!isLessonTarget(target) || target.includes('..') || target.includes('\\')) throw new Error('Destino de lección no permitido.');
  const file = path.resolve(ROOT, target), realRoot = fs.realpathSync(ROOT);
  let ancestor = file;
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const real = fs.realpathSync(ancestor);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error('El destino sale del repo; abre el proyecto fuente de la skill compartida.');
  if (fs.existsSync(file) && !fs.statSync(file).isFile()) throw new Error('El destino no es un archivo.');
  if (target === rel(LSN_FILE)) throw new Error('Elige el documento de conocimiento, no la lista de propuestas.');
  return file;
}
function lessonGuard(target) {
  lessonPath(target);
  if (!target.startsWith('docs/') && !listChanges().some(c => c.state === 'En desarrollo'))
    throw new Error(`${target} está fuera de docs/: se necesita un CHG En desarrollo antes de preparar o aplicar la propuesta.`);
}
function pendingLesson(key) {
  if (CHG_KEY_RE.test(key)) {
    const c = find(key.split('#')[0]), l = chgLessons(c).find(l => l.key === key);
    if (!l) throw new Error(`No existe la lección ${key}.`);
    if (l.target || l.discarded !== null) throw new Error(`${key} ya está decidida.`);
    return { ...l, key, source: rel(c.file), sourceText: c.text };
  }
  const l = commitLessons().find(l => l.id === key);
  if (!l) throw new Error(`No existe ${key}.`);
  if (l.decision !== 'pendiente') throw new Error(`${key} ya está decidida.`);
  return { ...l, key, source: rel(LSN_FILE), sourceText: fs.readFileSync(LSN_FILE, 'utf8') };
}
function findingProposal(target, l, before) {
  const role = BACKLOG_TARGET.exec(target)[1], prefix = BACKLOG_PREFIX[role];
  // El ID de origen permite recuperar una escritura cuyo marcado falló, sin duplicar el hallazgo.
  const existing = before.split(/(?=^### )/m).find(s => s.includes(`Origen: ${l.key}.`));
  if (existing) return { text: before, rule: existing.split('\n')[0], finding: new RegExp(`### (${prefix}-\\d+)`).exec(existing)?.[1] };
  const n = [...before.matchAll(new RegExp(`\\b${prefix}-(\\d{3,})\\b`, 'g'))].reduce((m, x) => Math.max(m, +x[1]), 0) + 1;
  const finding = `${prefix}-${String(n).padStart(3, '0')}`;
  const commits = (/\(commits?:\s*([^)]*)\)/.exec(l.text) || [])[1];
  const rule = l.text.replace(/^LECCI[ÓO]N(?:\([^)]*\))?:\s*/i, '').replace(/^corregir\s*—\s*/i, '').replace(/\s*\(commits?:[^)]*\)/, '').replace(/\s*·\s*destino sugerido:.*$/, '').trim();
  const item = `\n### ${finding} · ${rule.length > 80 ? rule.slice(0, 77) + '…' : rule}
- **Prioridad:** P2
- **Estado:** Abierto
- **Detectado:** ${today()}
- **Evidencia:** ${commits ? `commits ${commits}` : l.source} · ${l.text}
- **Impacto:** ${rule}
- **Solución recomendada:** por definir en el CHG.
- **Verificación:** por definir en el CHG.
- **Historial:** ${today()} — Origen: ${l.key}. Hallazgo registrado; corrección pendiente de CHG aprobado.
`;
  return { text: (before || `# Backlog de ${role.toLowerCase()}\n`).replace(/\s*$/, '\n') + item, rule, finding };
}
function lessonAgent(input) {
  const cfg = loadConfig();
  const prompt = `Prepara la incorporación mínima de una lección al documento destino. NO uses herramientas ni escribas archivos.
Compara con las reglas existentes: no dupliques reglas equivalentes. Si contradice otra regla, devuelve conflicts con la contradicción; no la resuelvas sin decisión del usuario. Una decisión explícita en la lección puede reemplazar la regla anterior.
Devuelve SOLO JSON {"rule":"regla concreta final, contenida literalmente en text","reason":"evidencia y motivo","conflicts":[],"text":"documento completo resultante"}.
Conserva todo el contenido ajeno. Si la regla ya está incorporada, devuelve el documento original y la regla existente en rule. No agregues contenido de producto a una skill general. Si falta el documento, crea un documento mínimo útil con título y regla. No introduzcas reglas ni ejemplos sin evidencia.
INPUT_JSON\n${JSON.stringify(input)}`;
  let r;
  try { r = execAgent(cfg, prompt, { mode: 'read', role: 'panel', capture: true, timeout: 120000 }); }
  catch (e) { throw new Error(`No se pudo preparar la propuesta: ${e.message} La lección sigue pendiente.`); }
  if (r.error || r.status !== 0) throw new Error(`No se pudo preparar la propuesta: ${r.error?.message || r.stderr || `agente terminó con código ${r.status}`}. La lección sigue pendiente.`);
  let value;
  try { value = JSON.parse(r.stdout.trim().replace(/^```(?:json)?\s*\n|\n```$/g, '')); }
  catch { throw new Error('El agente no devolvió una propuesta JSON válida. La lección sigue pendiente.'); }
  if (!Array.isArray(value.conflicts) || value.conflicts.some(c => typeof c !== 'string') || (typeof value.reason !== 'string' || !value.reason.trim())) throw new Error('Propuesta incompleta.');
  if (value.conflicts.length) return value;
  if (typeof value.text !== 'string' || !value.text.trim() || typeof value.rule !== 'string' || !value.rule.trim() || !value.text.includes(value.rule)) throw new Error('La propuesta no contiene la regla declarada.');
  return value;
}
function lessonDiff(before, after) {
  if (before === after) return '';
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
  return `@@ -${start + 1},${a.length - start - end} +${start + 1},${b.length - start - end} @@\n`
    + a.slice(start, a.length - end).map(l => '-' + l).concat(b.slice(start, b.length - end).map(l => '+' + l)).join('\n');
}
function previewLesson(key, requested) {
  const l = pendingLesson(key);
  let target = requested.replace(/\\/g, '/');
  // En el repo fuente, no escribir una copia instalada si está disponible el original.
  const skill = /^(?:\.claude\/skills|\.agents\/skills)\/([^/]+)\/SKILL\.md$/.exec(target);
  if (skill && fs.existsSync(path.join(ROOT, 'skills', skill[1], 'SKILL.md'))) target = `skills/${skill[1]}/SKILL.md`;
  lessonGuard(target);
  if (target === l.source) throw new Error('El destino no puede ser el documento de origen.');
  const file = lessonPath(target), existed = fs.existsSync(file), before = existed ? fs.readFileSync(file, 'utf8') : '';
  const finding = BACKLOG_TARGET.test(target);
  if (/^(?:LECCI[ÓO]N(?:\([^)]*\))?:\s*)?corregir\s*—/i.test(l.text) && !finding) throw new Error('Una corrección de código debe dirigirse al backlog del rol y continuar mediante un CHG aprobado.');
  const result = finding ? { ...findingProposal(target, l, before), reason: 'Registrar la evidencia para preparar un CHG; no corrige código.', conflicts: [] }
    : lessonAgent({ lesson: l.text, evidence: l.source, target, before, scope: target.startsWith('skills/') ? 'shared' : 'project' });
  const scope = target.startsWith('skills/') ? 'Compartida: fuente de la skill; afecta a los proyectos que usan esta instalación enlazada. Otras máquinas requieren actualizar el repo fuente; las copias del CLI se distribuyen con team update.'
    : 'Proyecto: solo este repositorio. No cambia otras instalaciones.';
  if (result.conflicts.length) return { key, target, scope, conflicts: result.conflicts, reason: result.reason, blocked: true };
  const proposal = { key, target, scope, rule: result.rule, reason: result.reason, conflicts: [], finding: result.finding || null,
    before, after: result.text, existed, source: l.source, sourceHash: lessonHash(l.sourceText), diff: lessonDiff(before, result.text), duplicate: before === result.text };
  const token = crypto.randomUUID();
  fs.writeFileSync(path.join(lessonPreviewDir(), token + '.json'), JSON.stringify(proposal), { flag: 'wx' });
  return { ...proposal, token };
}
function writeLessonFile(file, text) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function lessonPreviewDir() {
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  if (!fs.realpathSync(PREVIEW_DIR).startsWith(fs.realpathSync(ROOT) + path.sep)) throw new Error('La carpeta de propuestas sale del repo.');
  const ignore = path.join(PREVIEW_DIR, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n', { flag: 'wx' });
  return PREVIEW_DIR;
}
function acquireLessonLock(lock) {
  try {
    const fd = fs.openSync(lock, 'wx');
    fs.writeFileSync(fd, String(process.pid));
    return fd;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); } catch (err) {
        if (err.code === 'ESRCH') { fs.unlinkSync(lock); return acquireLessonLock(lock); }
      }
    }
    throw new Error('Otra lección se está aplicando. Reintenta cuando termine.');
  }
}
function acceptLesson(key, target, token) {
  if (!/^[0-9a-f-]{36}$/.test(token || '')) throw new Error('Primero revisa el diff: team lessons preview <lección> <destino>. Luego acepta con --proposal <token>.');
  const proposalFile = path.join(lessonPreviewDir(), token + '.json');
  const p = JSON.parse(fs.readFileSync(proposalFile, 'utf8'));
  if (p.key !== key || p.target !== target) throw new Error('La propuesta no corresponde a la lección y destino elegidos.');
  lessonGuard(p.target);
  const lock = path.join(PREVIEW_DIR, 'apply.lock');
  const fd = acquireLessonLock(lock);
  try {
    const l = pendingLesson(key);
    if (p.source !== l.source || p.sourceHash !== lessonHash(l.sourceText)) throw new Error('La lección cambió desde la propuesta. Prepara y revisa otra propuesta.');
    const file = lessonPath(p.target), exists = fs.existsSync(file), current = exists ? fs.readFileSync(file, 'utf8') : '';
    const applied = exists && current === p.after;
    if (!applied && (exists !== p.existed || current !== p.before)) throw new Error('El documento cambió desde la propuesta. Prepara y revisa otra propuesta; se conserva el trabajo ajeno.');
    if (!p.rule || !p.after.includes(p.rule)) throw new Error('La propuesta no contiene la regla aprobada.');
    if (!applied) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeLessonFile(file, p.after);
    }
    if (fs.readFileSync(lessonPath(p.target), 'utf8') !== p.after) throw new Error('No se pudo verificar la escritura. La lección sigue pendiente.');
    const mark = p.finding ? `${p.target}#${p.finding}` : p.target;
    // Marcar después de verificar. Si falla el marcado, el mismo token recupera la escritura.
    if (/^CHG-/.test(key)) decideChgLesson(key, mark, true);
    else {
      const text = l.sourceText.replace(new RegExp(`^(- ${key} · .+?)[ \\t]*(\\r?)$`, 'm'), (m, a, cr) => `${a} → ${mark}${cr}`);
      if (text === l.sourceText) throw new Error('No se pudo marcar la lección; reintenta con la misma propuesta.');
      writeLessonFile(LSN_FILE, text);
    }
    if (p.finding) out(`✔ ${key} → hallazgo ${p.finding} registrado en ${p.target}. Corrección pendiente de CHG aprobado.`);
    else out(`✔ ${key} incorporada y verificada en ${p.target}${p.duplicate ? ' (regla ya existente)' : ''}.`);
  } finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}
function decideChgLesson(key, value, accept) {
  const [, num, n] = CHG_KEY_RE.exec(key);
  const c = find(num);
  const l = chgLessons(c)[+n - 1];
  if (!l) fail(`No existe la lección ${key}.`);
  if (l.target || l.discarded !== null) fail(`${key} ya está decidida.`);
  if (accept && !isLessonTarget(value.split('#')[0])) fail('El destino debe ser un lineamiento (docs/*.md), una skill (…/SKILL.md), CLAUDE.md/AGENTS.md/GEMINI.md o docs/backlog/<ROL>.md');
  const mark = accept ? value : `descartada: ${value}`;
  const sec = c.text.search(/^## 9\./m);
  let count = 0;
  const head = c.text.slice(0, sec), body = c.text.slice(sec);
  const updated = body.replace(LESSON_LINE, (m, role, text) => {
    if (/^ninguna\b/i.test(text)) return m;
    return ++count === +n ? m.replace(/[ \t]*(\r?)$/, ` → ${mark}$1`) : m;
  });
  writeLessonFile(c.file, head + updated);
  if (!accept) out(`✔ ${key} descartada`);
}
function decideLesson(args, accept) {
  if (accept) {
    const pos = args.indexOf('--proposal');
    const rest = args.filter((a, i) => a !== '--apply' && a !== '--proposal' && !(pos >= 0 && i === pos + 1));
    const key = (rest[0] || '').toUpperCase();
    const target = (rest[1] || '').replace(/\\/g, '/');
    if (rest.length !== 2) fail('Uso: lessons accept <lección> <destino> --proposal <token>');
    try { return acceptLesson(key, target, pos >= 0 ? args[pos + 1] : null); } catch (e) { fail(e.message); }
  }
  const key = (args[0] || '').toUpperCase(), reason = args.slice(1).join(' ').trim();
  if (!reason) fail('Uso: lessons discard LSN-NNN|CHG-ID#n "motivo"');
  if (CHG_KEY_RE.test(key)) return decideChgLesson(key, reason, false);
  try { pendingLesson(key); } catch (e) { fail(e.message); }
  fs.writeFileSync(LSN_FILE, fs.readFileSync(LSN_FILE, 'utf8').replace(new RegExp(`^(- ${key} · .+?)[ \\t]*(\\r?)$`, 'm'), (m, a, cr) => `${a} → descartada: ${reason}${cr}`));
  out(`✔ ${key} descartada`);
}
// ---------- registro de lecciones y reglas (CHG-055) ----------
// Lecciones (historia), evaluación con IA, decisiones y reglas con identidad y versión en los lineamientos.
// Lo escribe solo el CLI. Existe desde «team lessons migrate»; antes, el flujo de CHG-040 sigue igual.
const LESSON_REGISTRY = path.join(DOCS, 'lessons', 'registry.json');
const RULE_MARK = /<!-- team:rule (R-\d{3,}) v(\d+) -->/;
const RELATIONS = ['nueva', 'duplicada', 'amplia', 'contradice', 'reemplaza'];
const ACTIONS = ['crear', 'fusionar', 'modificar', 'reemplazar', 'evidencia', 'descartar'];
const hasRegistry = () => fs.existsSync(LESSON_REGISTRY);
function readRegistry() {
  if (!hasRegistry()) throw new Error('Este repo aún no tiene registro de lecciones. Créalo con: team lessons migrate');
  const reg = JSON.parse(fs.readFileSync(LESSON_REGISTRY, 'utf8'));
  if (reg.v !== 1 || !Array.isArray(reg.lessons) || !Array.isArray(reg.rules)) throw new Error('docs/lessons/registry.json no tiene un formato válido.');
  return reg;
}
function writeRegistry(reg) {
  fs.mkdirSync(path.dirname(LESSON_REGISTRY), { recursive: true });
  writeLessonFile(LESSON_REGISTRY, JSON.stringify(reg, null, 2) + '\n');
}
const nextId = (list, prefix) => `${prefix}-${String(list.reduce((m, x) => Math.max(m, +x.id.slice(prefix.length + 1)), 0) + 1).padStart(3, '0')}`;
const oneLine = s => String(s || '').replace(/\s*\r?\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
const ruleHash = text => crypto.createHash('sha256').update(oneLine(text)).digest('hex');
const currentVersion = r => r.versions.find(v => v.v === r.current);
// Fuentes de lecciones: §9 de los CHG y LESSONS-FROM-COMMITS.md. La clave de origen evita duplicados.
function lessonSources() {
  const items = [];
  for (const c of listChanges()) for (const l of chgLessons(c)) items.push({ ref: l.key, kind: 'chg', role: l.role, text: l.text, evidence: rel(c.file), target: l.target, discarded: l.discarded, suggested: (/destino sugerido:\s*(\S+\.md)/.exec(l.text) || [])[1] || null });
  for (const l of commitLessons()) {
    const mark = l.mark || '';
    items.push({ ref: l.id, kind: 'commits', role: (/LECCI[ÓO]N\(([^)]*)\)/.exec(l.text) || [])[1] || '', text: l.text.replace(/^LECCI[ÓO]N(?:\([^)]*\))?:\s*/i, ''), evidence: `${rel(LSN_FILE)}${(/\(commits?:\s*([^)]*)\)/.exec(l.text) || [])[1] ? ` · commits ${(/\(commits?:\s*([^)]*)\)/.exec(l.text))[1]}` : ''}`,
      target: l.decision === 'incorporada' ? mark : null, discarded: l.decision === 'descartada' ? mark.replace(/^descartada:?\s*/, '') || '—' : null, suggested: (/destino sugerido:\s*(\S+\.md)/.exec(l.text) || [])[1] || null });
  }
  return items;
}
// Lleva al registro las lecciones nuevas como Detectadas (idempotente por origen).
function syncRegistry(reg) {
  let added = 0;
  for (const s of lessonSources()) {
    if (reg.lessons.some(l => l.source.ref === s.ref)) continue;
    if (s.target || s.discarded !== null) continue; // decididas antes del registro: las trae migrate
    reg.lessons.push({ id: nextId(reg.lessons, 'L'), source: { kind: s.kind, ref: s.ref }, role: s.role, text: s.text, evidence: s.evidence, suggestedTarget: s.suggested, state: 'detectada', createdAt: new Date().toISOString(), evaluation: null, decision: null });
    added++;
  }
  return added;
}
function registryWithSync() {
  const reg = readRegistry();
  if (syncRegistry(reg)) writeRegistry(reg);
  return reg;
}
// Línea de una regla en su lineamiento: «- texto <!-- team:rule R-NNN vN -->».
function findRuleLine(text, id) {
  const lines = text.split('\n');
  const i = lines.findIndex(l => { const m = RULE_MARK.exec(l); return m && m[1] === id; });
  return i === -1 ? null : { index: i, line: lines[i], text: lines[i].replace(RULE_MARK, '').replace(/^\s*[-*]\s+/, '').trim(), version: +RULE_MARK.exec(lines[i])[2] };
}
const ruleLine = (id, v, text) => `- ${oneLine(text)} <!-- team:rule ${id} v${v} -->`;
// Inserta al final de la sección indicada (encabezado «## …»); si no existe, al final del documento.
function insertRule(doc, line, anchor) {
  const lines = (doc || '').replace(/\s*$/, '').split('\n');
  const want = oneLine(anchor || '').replace(/^#+\s*/, '').toLowerCase();
  const at = want ? lines.findIndex(l => /^#{2,3}\s/.test(l) && l.replace(/^#+\s*/, '').trim().toLowerCase() === want) : -1;
  if (at === -1) return (doc && doc.trim() ? lines.join('\n') + '\n\n' : '') + line + '\n';
  let end = at + 1;
  while (end < lines.length && !/^#{1,3}\s/.test(lines[end])) end++;
  while (end > at + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, line);
  return lines.join('\n') + '\n';
}
function checkRules(reg) {
  return reg.rules.filter(r => r.state === 'activa').map(r => {
    if (r.located === false) return { id: r.id, target: r.target, status: 'sin ubicar' };
    let doc = '';
    try { doc = fs.readFileSync(lessonPath(r.target), 'utf8'); } catch { return { id: r.id, target: r.target, status: 'destino ausente' }; }
    const found = findRuleLine(doc, r.id);
    if (!found) return { id: r.id, target: r.target, status: 'sin marcador' };
    if (found.version !== r.current) return { id: r.id, target: r.target, status: `versión v${found.version} en el documento (registro v${r.current})` };
    return { id: r.id, target: r.target, status: ruleHash(found.text) === currentVersion(r).hash ? 'ok' : 'editada fuera del registro' };
  });
}
// El agente configurado (panelAgent o agent), sin permisos de edición; devuelve solo JSON.
function agentJson(prompt, failMsg, { cwd = ROOT, override } = {}) {
  const cfg = loadConfig();
  let r;
  try { r = execAgent(cfg, prompt, { mode: 'read', role: 'panel', cwd, capture: true, timeout: +process.env.TEAM_AGENT_TIMEOUT || 180000, override }); }
  catch (e) { throw new Error(`No hay un agente disponible para evaluar (${e.message}). ${failMsg}`); }
  if (r.error || r.status !== 0) throw new Error(`No hay un agente disponible para evaluar (${r.error?.code === 'ENOENT' ? `no se encontró "${r.argv[0]}"` : r.error?.message || `terminó con código ${r.status}`}). ${failMsg}`);
  try { return JSON.parse(r.stdout.trim().replace(/^```(?:json)?\s*\n|\n```$/g, '')); }
  catch { throw new Error(`El agente no devolvió JSON válido. ${failMsg}`); }
}
const words = s => new Set(oneLine(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(w => w.length > 3));
// Preselección sin tokens: solo limita qué reglas ve la IA; la relación la decide la IA.
function candidateRules(reg, lesson, max = 8) {
  const lw = words(lesson.text);
  return reg.rules.filter(r => r.state === 'activa').map(r => {
    const rw = words(currentVersion(r).text);
    const common = [...lw].filter(w => rw.has(w)).length;
    return { r, score: common / Math.max(1, Math.min(lw.size, rw.size)) + (lesson.suggestedTarget && r.target === lesson.suggestedTarget ? 1 : 0) };
  }).sort((a, b) => b.score - a.score).slice(0, max).map(x => x.r);
}
function evaluateLesson(reg, id) {
  const l = reg.lessons.find(x => x.id === id);
  if (!l) throw new Error(`No existe ${id}.`);
  if (!['detectada', 'evaluada'].includes(l.state)) throw new Error(`${id} ya está decidida (${l.state}).`);
  const candidates = candidateRules(reg, l);
  const prompt = `Evalúa una lección contra las reglas vigentes del proyecto. NO uses herramientas ni escribas archivos.
Decide su relación: "nueva" (no hay regla equivalente), "duplicada" (ya la dice una regla), "amplia" (agrega a una regla), "contradice" (choca con una regla), "reemplaza" (una regla queda obsoleta).
Recomienda una acción: "crear", "fusionar" (unir con una regla), "modificar" (cambiar una regla), "reemplazar" (nueva regla en lugar de otra), "evidencia" (no cambia reglas; queda como evidencia de una regla) o "descartar".
Devuelve SOLO JSON {"relation":"…","rules":["R-NNN"],"reason":"…","recommended":{"action":"…","rule":"R-NNN o null","target":"docs/ARCHIVO.md","section":"título de la sección donde va, o null","text":"texto final de la regla en una línea, o null si no cambia reglas"}}.
Usa solo ids de las reglas candidatas. No inventes evidencia.
INPUT_JSON\n${JSON.stringify({ lesson: { id: l.id, text: l.text, role: l.role, evidence: l.evidence, suggestedTarget: l.suggestedTarget }, rules: candidates.map(r => ({ id: r.id, target: r.target, text: currentVersion(r).text })) })}`;
  const v = agentJson(prompt, `${id} sigue pendiente.`);
  const ids = new Set(candidates.map(r => r.id));
  const rec = v.recommended || {};
  if (!RELATIONS.includes(v.relation) || !Array.isArray(v.rules) || v.rules.some(r => !ids.has(r)) || typeof v.reason !== 'string' || !v.reason.trim()
    || !ACTIONS.includes(rec.action) || (['fusionar', 'modificar', 'reemplazar', 'evidencia'].includes(rec.action) && !ids.has(rec.rule))
    || (['crear', 'fusionar', 'modificar', 'reemplazar'].includes(rec.action) && (typeof rec.text !== 'string' || !rec.text.trim() || !isLessonTarget(rec.target || ''))))
    throw new Error(`La evaluación de la IA no es válida (relación, reglas o acción). ${id} sigue pendiente.`);
  const agent = executorName(loadConfig(), 'panel');
  l.evaluation = { at: new Date().toISOString(), agent, relation: v.relation, rules: v.rules, reason: oneLine(v.reason), recommended: { action: rec.action, rule: rec.rule || null, target: rec.target || null, section: rec.section || null, text: rec.text ? oneLine(rec.text) : null } };
  l.state = 'evaluada';
  return l;
}
// Marca la fuente (línea de §9 o LSN) con la decisión, para trazar desde la lección hasta la regla.
function markSource(l, mark) {
  if (l.source.kind === 'chg') {
    const [, num, n] = CHG_KEY_RE.exec(l.source.ref);
    const c = find(num);
    const sec = c.text.search(/^## 9\./m);
    let count = 0;
    const body = c.text.slice(sec).replace(LESSON_LINE, (m, role, text) => {
      if (/^ninguna\b/i.test(text)) return m;
      return ++count === +n && !/→/.test(text) ? m.replace(/[ \t]*(\r?)$/, ` → ${mark}$1`) : m;
    });
    writeLessonFile(c.file, c.text.slice(0, sec) + body);
  } else if (l.source.kind === 'commits' && fs.existsSync(LSN_FILE)) {
    const text = fs.readFileSync(LSN_FILE, 'utf8');
    writeLessonFile(LSN_FILE, text.replace(new RegExp(`^(- ${l.source.ref} · (?:(?!→).)+?)[ \\t]*(\\r?)$`, 'm'), (m, a, cr) => `${a} → ${mark}${cr}`));
  }
}
const regHash = () => lessonHash(fs.readFileSync(LESSON_REGISTRY, 'utf8'));
function saveProposal(p) {
  const token = crypto.randomUUID();
  fs.writeFileSync(path.join(lessonPreviewDir(), token + '.json'), JSON.stringify(p), { flag: 'wx' });
  return { ...p, token };
}
function loadProposal(token) {
  if (!/^[0-9a-f-]{36}$/.test(token || '')) throw new Error('Primero revisa el diff (preview). Luego acepta con --proposal <token>.');
  const file = path.join(lessonPreviewDir(), token + '.json');
  if (!fs.existsSync(file)) throw new Error('La propuesta no existe o ya se usó. Prepara otra.');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
// Vista previa de una decisión que escribe un lineamiento: crear, fusionar, modificar o reemplazar.
function registryPreview(id, opts = {}) {
  const reg = registryWithSync();
  let l = reg.lessons.find(x => x.id === id);
  if (!l) throw new Error(`No existe ${id}.`);
  if (l.state === 'detectada') { l = evaluateLesson(reg, id); writeRegistry(reg); }
  if (l.state !== 'evaluada') throw new Error(`${id} ya está decidida (${l.state}).`);
  const rec = l.evaluation.recommended;
  const action = opts.action || rec.action;
  if (!['crear', 'fusionar', 'modificar', 'reemplazar'].includes(action)) throw new Error(action === 'evidencia' ? `Usa: team lessons keep ${id} ${rec.rule}` : action === 'descartar' ? `La IA recomienda descartar: team lessons discard ${id} "motivo"` : `Acción desconocida: ${action}`);
  if (l.evaluation.relation === 'contradice' && action !== 'reemplazar') throw new Error(`Contradice ${l.evaluation.rules.join(', ')}: elige reemplazarla (--action reemplazar --rule ${l.evaluation.rules[0]}) o descarta la lección.`);
  const ruleId = opts.rule || rec.rule || l.evaluation.rules[0] || null;
  const old = action === 'crear' ? null : reg.rules.find(r => r.id === ruleId && r.state === 'activa');
  if (action !== 'crear' && !old) throw new Error(`${action} necesita una regla activa (--rule R-NNN).`);
  const text = oneLine(opts.text || rec.text || (old && currentVersion(old).text));
  if (!text) throw new Error('Falta el texto de la regla.');
  const target = old ? old.target : (opts.target || rec.target || l.suggestedTarget);
  if (!target || BACKLOG_TARGET.test(target)) throw new Error('Elige un lineamiento de destino (docs/ARCHIVO.md, una skill o un archivo de instrucciones).');
  lessonGuard(target);
  const file = lessonPath(target), existed = fs.existsSync(file), before = existed ? fs.readFileSync(file, 'utf8') : '';
  const newId = action === 'crear' || action === 'reemplazar' ? nextId(reg.rules, 'R') : old.id;
  const version = action === 'crear' || action === 'reemplazar' ? 1 : old.current + 1;
  const line = ruleLine(newId, version, text);
  const found = old && findRuleLine(before, old.id);
  const after = found ? before.split('\n').map((x, i) => i === found.index ? line : x).join('\n') : insertRule(before, line, rec.section);
  return saveProposal({ kind: 'registry', lesson: id, action, rule: newId, replaces: action === 'reemplazar' ? old.id : null, version, text, target, before, after, existed, regHash: regHash(), diff: lessonDiff(before, after) });
}
function applyRegistryProposal(p) {
  const reg = readRegistry();
  if (regHash() !== p.regHash) throw new Error('El registro cambió desde la propuesta. Prepara y revisa otra.');
  lessonGuard(p.target);
  const file = lessonPath(p.target), exists = fs.existsSync(file), current = exists ? fs.readFileSync(file, 'utf8') : '';
  if (current !== p.after && (exists !== p.existed || current !== p.before)) throw new Error('El documento cambió desde la propuesta. Prepara y revisa otra; se conserva el trabajo ajeno.');
  if (current !== p.after) { fs.mkdirSync(path.dirname(file), { recursive: true }); writeLessonFile(file, p.after); }
  if (fs.readFileSync(file, 'utf8') !== p.after) throw new Error('No se pudo verificar la escritura.');
  const at = new Date().toISOString();
  const by = process.env.TEAM_ACTOR === 'panel' ? 'panel' : 'cli';
  if (p.kind === 'registry') {
    const l = reg.lessons.find(x => x.id === p.lesson);
    if (p.action === 'crear' || p.action === 'reemplazar') reg.rules.push({ id: p.rule, target: p.target, state: 'activa', located: true, current: 1, versions: [{ v: 1, text: p.text, hash: ruleHash(p.text), at, from: [l.id], action: p.action }], evidence: [l.id], relations: [], replacedBy: null });
    else { const r = reg.rules.find(x => x.id === p.rule); r.current = p.version; r.located = true; r.versions.push({ v: p.version, text: p.text, hash: ruleHash(p.text), at, from: [l.id], action: p.action }); r.evidence = [...new Set([...(r.evidence || []), l.id])]; }
    if (p.replaces) { const o = reg.rules.find(x => x.id === p.replaces); o.state = 'reemplazada'; o.replacedBy = p.rule; o.relations.push({ type: 'reemplazada por', rule: p.rule, at }); }
    l.state = 'incorporada';
    l.decision = { at, by, action: p.action, rule: p.rule, version: p.version };
    writeRegistry(reg);
    markSource(l, `${p.rule} v${p.version}`);
    return `✔ ${l.id} incorporada en ${p.rule} v${p.version} (${p.target})${p.replaces ? `; ${p.replaces} queda reemplazada` : ''}.`;
  }
  // Revertir o reinstalar una regla: una versión nueva con el texto de una anterior.
  const r = reg.rules.find(x => x.id === p.rule);
  r.versions.push({ v: p.version, text: p.text, hash: ruleHash(p.text), at, from: [], action: `revertir a v${p.from}` });
  r.current = p.version; r.state = 'activa'; r.located = true;
  writeRegistry(reg);
  return `✔ ${r.id} vuelve al texto de v${p.from} como v${p.version} (${p.target}).`;
}
function revertPreview(ruleId, to) {
  const reg = readRegistry();
  const r = reg.rules.find(x => x.id === ruleId);
  if (!r) throw new Error(`No existe ${ruleId}.`);
  const v = r.versions.find(x => x.v === +to);
  if (!v) throw new Error(`${ruleId} no tiene la versión ${to}.`);
  if (r.state === 'reemplazada') throw new Error(`${ruleId} fue reemplazada por ${r.replacedBy}; revierte esa regla.`);
  lessonGuard(r.target);
  const file = lessonPath(r.target), existed = fs.existsSync(file), before = existed ? fs.readFileSync(file, 'utf8') : '';
  const version = Math.max(...r.versions.map(x => x.v)) + 1;
  const line = ruleLine(r.id, version, v.text);
  const found = findRuleLine(before, r.id);
  const after = found ? before.split('\n').map((x, i) => i === found.index ? line : x).join('\n') : insertRule(before, line, null);
  return saveProposal({ kind: 'revert', rule: r.id, from: v.v, version, text: v.text, target: r.target, before, after, existed, regHash: regHash(), diff: lessonDiff(before, after) });
}
function retireRule(ruleId, why) {
  const reg = readRegistry();
  const r = reg.rules.find(x => x.id === ruleId);
  if (!r || r.state !== 'activa') throw new Error(`${ruleId} no es una regla activa.`);
  lessonGuard(r.target);
  const file = lessonPath(r.target);
  if (fs.existsSync(file)) {
    const doc = fs.readFileSync(file, 'utf8'), found = findRuleLine(doc, r.id);
    if (found) writeLessonFile(file, doc.split('\n').filter((_, i) => i !== found.index).join('\n'));
  }
  r.state = 'retirada'; r.retired = { at: new Date().toISOString(), reason: why };
  writeRegistry(reg);
  return `✔ ${ruleId} retirada de ${r.target}. Su historia queda en el registro (team lessons revert ${ruleId} --to ${r.current} la reinstala).`;
}
function keepAsEvidence(id, ruleId) {
  const reg = registryWithSync();
  const l = reg.lessons.find(x => x.id === id), r = reg.rules.find(x => x.id === ruleId && x.state === 'activa');
  if (!l || !['detectada', 'evaluada'].includes(l.state)) throw new Error(`${id} no está pendiente.`);
  if (!r) throw new Error(`${ruleId} no es una regla activa.`);
  l.state = 'evidencia'; l.decision = { at: new Date().toISOString(), by: process.env.TEAM_ACTOR === 'panel' ? 'panel' : 'cli', action: 'evidencia', rule: r.id, version: r.current };
  r.evidence = [...new Set([...(r.evidence || []), l.id])];
  writeRegistry(reg);
  markSource(l, `evidencia de ${r.id}`);
  return `✔ ${id} queda como evidencia de ${r.id} (sin cambiar la regla).`;
}
function discardRegistry(id, why) {
  const reg = registryWithSync();
  const l = reg.lessons.find(x => x.id === id);
  if (!l || !['detectada', 'evaluada'].includes(l.state)) throw new Error(`${id} no está pendiente.`);
  l.state = 'descartada'; l.decision = { at: new Date().toISOString(), by: process.env.TEAM_ACTOR === 'panel' ? 'panel' : 'cli', action: 'descartar', reason: oneLine(why) };
  writeRegistry(reg);
  markSource(l, `descartada: ${oneLine(why)}`);
  return `✔ ${id} descartada`;
}
// Revisión global con IA: duplicados y contradicciones entre reglas ya activas.
function reviewRules() {
  const reg = readRegistry();
  const active = reg.rules.filter(r => r.state === 'activa');
  if (active.length < 2) return { relations: [], message: 'Hay menos de dos reglas activas: nada que comparar.' };
  const v = agentJson(`Revisa las reglas activas del proyecto y señala duplicados y contradicciones. NO uses herramientas.
Devuelve SOLO JSON {"relations":[{"type":"duplicada|contradice","rules":["R-NNN","R-NNN"],"reason":"…"}]}. Usa solo los ids dados; si no hay, devuelve una lista vacía.
INPUT_JSON\n${JSON.stringify(active.map(r => ({ id: r.id, target: r.target, text: currentVersion(r).text })))}`, 'Las reglas no cambiaron.');
  const ids = new Set(active.map(r => r.id));
  if (!Array.isArray(v.relations) || v.relations.some(x => !['duplicada', 'contradice'].includes(x.type) || !Array.isArray(x.rules) || x.rules.length !== 2 || x.rules.some(r => !ids.has(r)))) throw new Error('La revisión de la IA no es válida. Las reglas no cambiaron.');
  const at = new Date().toISOString();
  for (const x of v.relations) for (const [a, b] of [x.rules, [...x.rules].reverse()]) {
    const r = reg.rules.find(y => y.id === a);
    r.relations = (r.relations || []).filter(y => !(y.rule === b && ['duplicada', 'contradice'].includes(y.type)));
    r.relations.push({ type: x.type, rule: b, reason: oneLine(x.reason), at });
  }
  writeRegistry(reg);
  return { relations: v.relations, message: v.relations.length ? `${v.relations.length} relación(es) encontrada(s).` : 'Sin duplicados ni contradicciones.' };
}
// Migración: el registro nace de las lecciones existentes, sin borrar los archivos anteriores.
const cleanRuleText = t => oneLine(t).replace(/^(agregar|corregir)\s*—\s*/i, '').replace(/\s*\(commits?:[^)]*\)/g, '').replace(/\s*·\s*destino sugerido:.*$/i, '').trim();
function migrationPlan() {
  const reg = { v: 1, migratedAt: new Date().toISOString(), lessons: [], rules: [] };
  for (const s of lessonSources()) {
    const id = nextId(reg.lessons, 'L');
    const l = { id, source: { kind: s.kind, ref: s.ref }, role: s.role, text: s.text, evidence: s.evidence, suggestedTarget: s.suggested, state: 'detectada', createdAt: reg.migratedAt, evaluation: null, decision: null };
    if (s.discarded !== null) { l.state = 'descartada'; l.decision = { at: reg.migratedAt, by: 'migración', action: 'descartar', reason: s.discarded }; }
    else if (s.target) {
      const [target, finding] = s.target.split('#');
      if (BACKLOG_TARGET.test(target)) { l.state = 'incorporada'; l.decision = { at: reg.migratedAt, by: 'migración', action: 'hallazgo', target, finding: finding || null }; }
      else {
        const rid = nextId(reg.rules, 'R'), text = cleanRuleText(s.text);
        let doc = ''; try { doc = fs.readFileSync(lessonPath(target), 'utf8'); } catch { /* sin destino */ }
        // Ubicación: la línea idéntica o, si no, la más parecida (Dice ≥ 0,4) entre las no marcadas.
        const lines = doc ? doc.split('\n').filter(x => /^\s*[-*]\s+\S/.test(x) && !RULE_MARK.test(x)).map(x => oneLine(x.replace(/^\s*[-*]\s+/, ''))) : [];
        const taken = new Set(reg.rules.filter(r => r.target === target && r.match).map(r => r.match));
        const tw = words(text);
        // Dice (2·comunes / (a + b)) sin la fecha de las entradas de decisiones; a igualdad, gana la línea sin fecha.
        const dated = x => new RegExp(`^${HISTORY_STAMP}\\b`).test(x);
        const best = lines.filter(x => !taken.has(x)).map(x => { const w = words(x.replace(new RegExp(`^${HISTORY_STAMP}\\s*[—-]\\s*`), '')); const score = 2 * [...tw].filter(y => w.has(y)).length / Math.max(1, tw.size + w.size); return { x, score, rank: score + (dated(x) ? 0 : 0.1) }; }).sort((a, b) => b.rank - a.rank)[0];
        const match = lines.includes(text) ? text : best && best.score >= 0.4 ? best.x : null;
        const ruleText = match || text;
        reg.rules.push({ id: rid, target, state: 'activa', located: !!match, match, matchScore: match === text ? 1 : best ? Math.min(0.99, Math.round(best.score * 100) / 100) : 0, current: 1, versions: [{ v: 1, text: ruleText, hash: ruleHash(ruleText), at: reg.migratedAt, from: [id], action: 'migrada' }], evidence: [id], relations: [], replacedBy: null });
        l.state = 'incorporada'; l.decision = { at: reg.migratedAt, by: 'migración', action: 'crear', rule: rid, version: 1 };
      }
    }
    reg.lessons.push(l);
  }
  return reg;
}
const sourcesHash = () => lessonHash(JSON.stringify(lessonSources()));
function migrateCommand(args) {
  const pi = args.indexOf('--proposal');
  if (pi === -1) {
    if (hasRegistry()) throw new Error('El registro ya existe (docs/lessons/registry.json).');
    const reg = migrationPlan();
    const count = st => reg.lessons.filter(l => l.state === st).length;
    const p = saveProposal({ kind: 'migrate', registry: reg, sources: sourcesHash() });
    return { ...p, summary: { lessons: reg.lessons.length, incorporated: count('incorporada'), discarded: count('descartada'), pending: count('detectada'), rules: reg.rules.length, unlocated: reg.rules.filter(r => !r.located).length, approximate: reg.rules.filter(r => r.located && r.matchScore !== 1).length } };
  }
  const p = loadProposal(args[pi + 1]);
  if (p.kind !== 'migrate') throw new Error('La propuesta no es una migración.');
  if (hasRegistry()) throw new Error('El registro ya existe.');
  if (sourcesHash() !== p.sources) throw new Error('Las lecciones cambiaron desde la vista previa. Vuelve a ejecutar team lessons migrate.');
  // Las reglas ubicadas reciben su marcador en el lineamiento (una línea con el mismo texto).
  for (const r of p.registry.rules.filter(x => x.located)) {
    lessonGuard(r.target);
    const file = lessonPath(r.target), doc = fs.readFileSync(file, 'utf8');
    const lines = doc.split('\n');
    const i = lines.findIndex(x => !RULE_MARK.test(x) && oneLine(x.replace(/^\s*[-*]\s+/, '')) === currentVersion(r).text);
    if (i === -1) { r.located = false; delete r.match; continue; }
    delete r.match; delete r.matchScore;
    lines[i] = `${lines[i].replace(/\s+$/, '')} <!-- team:rule ${r.id} v1 -->`;
    writeLessonFile(file, lines.join('\n'));
  }
  writeRegistry(p.registry);
  fs.rmSync(path.join(lessonPreviewDir(), args[pi + 1] + '.json'), { force: true });
  return { applied: true, rules: p.registry.rules.length, lessons: p.registry.lessons.length };
}
// Traduce claves anteriores (LSN-NNN, CHG-ID#n) a su L-NNN.
function registryKey(reg, key) {
  if (/^L-\d{3,}$/.test(key)) return key;
  const l = reg.lessons.find(x => x.source.ref === key);
  if (!l) throw new Error(`No existe ${key} en el registro.`);
  return l.id;
}
function registryCommand(args) {
  const op = args[0], json = args.includes('--json');
  const say = (msg, data) => out(json ? JSON.stringify(data ?? { message: msg }) : msg);
  if (op === 'migrate') {
    const r = migrateCommand(args);
    if (r.applied) return say(`✔ Registro creado: ${r.lessons} lecciones, ${r.rules} reglas (docs/lessons/registry.json).`, r);
    const s = r.summary;
    if (json) return out(JSON.stringify(r));
    out(`Vista previa de la migración:\n  ${s.lessons} lecciones: ${s.incorporated} incorporadas, ${s.discarded} descartadas, ${s.pending} pendientes\n  ${s.rules} reglas activas: ${s.rules - s.unlocated - s.approximate} idénticas, ${s.approximate} parecidas (revisa la línea), ${s.unlocated} sin ubicar`);
    r.registry.rules.forEach(x => {
      const lesson = r.registry.lessons.find(l => l.id === x.evidence[0]);
      out(`  ${x.id} · ${x.target} · ${!x.located ? 'sin ubicar (queda sin marcador)' : x.matchScore === 1 ? 'idéntica: se marca' : `parecida (${Math.round(x.matchScore * 100)} %): se marca esta línea`}`);
      out(`      lección: ${lesson.text.slice(0, 110)}`);
      if (x.located && x.matchScore !== 1) out(`      línea:   ${x.match.slice(0, 110)}`);
    });
    r.registry.lessons.filter(x => x.state === 'detectada').forEach(x => out(`  ${x.id} · pendiente · ${x.source.ref} · ${x.text.slice(0, 80)}`));
    out(`\nLos archivos anteriores no se modifican. Para crear el registro:\nteam lessons migrate --proposal ${r.token}`);
    return;
  }
  const reg = registryWithSync();
  if (op === 'rules') {
    const list = reg.rules.filter(r => args.includes('--all') || r.state === 'activa');
    if (json) return out(JSON.stringify({ rules: list, check: checkRules(reg) }));
    if (!list.length) return out('Sin reglas activas.');
    const chk = Object.fromEntries(checkRules(reg).map(x => [x.id, x.status]));
    list.forEach(r => out(`${r.id} v${r.current} · ${r.state} · ${r.target}${chk[r.id] && chk[r.id] !== 'ok' ? ` · ${chk[r.id]}` : ''}\n  ${currentVersion(r).text}`));
    return;
  }
  if (op === 'show') {
    const id = (args[1] || '').toUpperCase();
    const item = id.startsWith('R-') ? reg.rules.find(r => r.id === id) : reg.lessons.find(l => l.id === registryKey(reg, id));
    if (!item) throw new Error(`No existe ${id}.`);
    if (json) return out(JSON.stringify(item));
    if (id.startsWith('R-')) {
      out(`${item.id} · ${item.target} · v${item.current} · ${item.state}${item.replacedBy ? ` por ${item.replacedBy}` : ''}${item.located === false ? ' · sin ubicar' : ''}\n${currentVersion(item).text}`);
      out(`Evidencia: ${(item.evidence || []).map(e => `${e} (${reg.lessons.find(l => l.id === e)?.source.ref || '?'})`).join(' · ') || '—'}`);
      out(`Versiones:\n${item.versions.map(v => `  v${v.v} · ${v.at.slice(0, 10)} · ${v.action}${v.from.length ? ` (${v.from.join(', ')})` : ''}`).join('\n')}`);
      if ((item.relations || []).length) out(`Relaciones: ${item.relations.map(r => `${r.type} ${r.rule}`).join(' · ')}`);
    } else {
      out(`${item.id} · ${item.state} · ${item.source.ref}${item.role ? ` · ${item.role}` : ''}\n${item.text}\nEvidencia: ${item.evidence}`);
      if (item.evaluation) out(`IA (${item.evaluation.agent}): ${item.evaluation.relation}${item.evaluation.rules.length ? ' ' + item.evaluation.rules.join(', ') : ''} · ${item.evaluation.reason}\nRecomendado: ${item.evaluation.recommended.action}${item.evaluation.recommended.rule ? ' ' + item.evaluation.recommended.rule : ''}`);
      if (item.decision) out(`Decisión: ${item.decision.action}${item.decision.rule ? ` ${item.decision.rule} v${item.decision.version}` : ''}${item.decision.reason ? ` · ${item.decision.reason}` : ''}`);
    }
    return;
  }
  if (op === 'check') {
    const res = checkRules(reg);
    if (json) return out(JSON.stringify({ rules: res }));
    const bad = res.filter(r => r.status !== 'ok');
    out(bad.length ? bad.map(r => `⚠ ${r.id} · ${r.target} · ${r.status}`).join('\n') : `✔ ${res.length} regla(s) activa(s) coinciden con su lineamiento.`);
    return;
  }
  if (op === 'evaluate') {
    const l = evaluateLesson(reg, registryKey(reg, (args[1] || '').toUpperCase()));
    writeRegistry(reg);
    const e = l.evaluation;
    return say(`${l.id}: ${e.relation}${e.rules.length ? ' ' + e.rules.join(', ') : ''} · ${e.reason}\nRecomendado: ${e.recommended.action}${e.recommended.rule ? ' ' + e.recommended.rule : ''}${e.recommended.text ? `\n  «${e.recommended.text}»` : ''}`, l);
  }
  if (op === 'keep') return say(keepAsEvidence(registryKey(reg, (args[1] || '').toUpperCase()), (args[2] || '').toUpperCase()));
  if (op === 'retire') { const why = args.slice(2).filter(a => a !== '--json').join(' ').trim(); if (!why) throw new Error('Uso: lessons retire R-NNN "motivo"'); return say(retireRule((args[1] || '').toUpperCase(), why)); }
  if (op === 'review-rules') {
    startRun('lessons', null, loadConfig());
    const r = reviewRules();
    return say(r.message + (r.relations.length && !json ? '\n' + r.relations.map(x => `  ${x.type}: ${x.rules.join(' ↔ ')} · ${x.reason}`).join('\n') : ''), r);
  }
  if (op === 'revert') {
    const to = args[args.indexOf('--to') + 1];
    if (!args.includes('--to') || !/^\d+$/.test(to || '')) throw new Error('Uso: lessons revert R-NNN --to N');
    const p = revertPreview((args[1] || '').toUpperCase(), to);
    if (json) return out(JSON.stringify(p));
    out(`${p.rule}: v${p.from} → v${p.version} en ${p.target}\n${p.diff}\n\nPara aceptar exactamente esta propuesta:\nteam lessons accept ${p.rule} --proposal ${p.token}`);
    return;
  }
  if (op === 'preview') {
    const id = registryKey(reg, (args[1] || '').toUpperCase());
    const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
    const target = args[2] && !args[2].startsWith('--') ? args[2].replace(/\\/g, '/') : opt('--target');
    const p = registryPreview(id, { action: opt('--action'), rule: opt('--rule')?.toUpperCase(), text: opt('--text'), target });
    if (json) return out(JSON.stringify(p));
    const e = readRegistry().lessons.find(x => x.id === id).evaluation;
    out(`${id} → ${p.action} ${p.rule} v${p.version} en ${p.target}${p.replaces ? ` (reemplaza ${p.replaces})` : ''}\nIA: ${e.relation}${e.rules.length ? ' ' + e.rules.join(', ') : ''} · ${e.reason}\n${p.diff || 'Sin cambios en el documento.'}\n\nPara aceptar exactamente esta propuesta:\nteam lessons accept ${id} --proposal ${p.token}`);
    return;
  }
  if (op === 'accept') {
    const pi = args.indexOf('--proposal');
    const p = loadProposal(pi >= 0 ? args[pi + 1] : null);
    const key = (args[1] || '').toUpperCase();
    if (!['registry', 'revert'].includes(p.kind) || (p.kind === 'registry' ? p.lesson !== registryKey(reg, key) : p.rule !== key)) throw new Error('La propuesta no corresponde a la lección o regla elegida.');
    const lock = path.join(PREVIEW_DIR, 'apply.lock');
    const fd = acquireLessonLock(lock);
    try { const msg = applyRegistryProposal(p); fs.rmSync(path.join(lessonPreviewDir(), args[pi + 1] + '.json'), { force: true }); return say(msg); }
    finally { fs.closeSync(fd); fs.unlinkSync(lock); }
  }
  if (op === 'discard') { const why = args.slice(2).filter(a => a !== '--json').join(' ').trim(); if (!why) throw new Error('Uso: lessons discard L-NNN "motivo"'); return say(discardRegistry(registryKey(reg, (args[1] || '').toUpperCase()), why)); }
  // Listado
  if (json) return null;
  const pending = reg.lessons.filter(l => ['detectada', 'evaluada'].includes(l.state));
  out(`Propuestas: ${pending.length} · Reglas activas: ${reg.rules.filter(r => r.state === 'activa').length} · Lecciones en la historia: ${reg.lessons.length}`);
  pending.forEach(l => out(`  ${l.id} · ${l.state}${l.evaluation ? ` (${l.evaluation.relation}${l.evaluation.rules.length ? ' ' + l.evaluation.rules.join(', ') : ''})` : ''} · ${l.source.ref} · ${l.text.slice(0, 90)}`));
  if (pending.length) out('Evalúa: team lessons evaluate L-NNN · decide: team lessons preview L-NNN [--action …] · keep L-NNN R-NNN · discard L-NNN "motivo"');
  const chk = checkRules(reg).filter(r => r.status !== 'ok');
  if (chk.length) out(`Reglas a revisar: ${chk.map(r => `${r.id} (${r.status})`).join(', ')}`);
  return true;
}

function lessonsCommand(args = []) {
  // CHG-055: con registro, las lecciones se deciden contra reglas con identidad; sin él, el flujo de CHG-040 sigue igual.
  const REG_OPS = ['migrate', 'rules', 'show', 'check', 'evaluate', 'keep', 'retire', 'review-rules', 'revert'];
  if (REG_OPS.includes(args[0]) || (hasRegistry() && ['preview', 'accept', 'discard'].includes(args[0]))) {
    try { registryCommand(args); return; } catch (e) { fail(e.message); }
  }
  if (hasRegistry() && !args.includes('--from-commits')) {
    if (args.includes('--json')) {
      let reg; try { reg = registryWithSync(); } catch (e) { fail(e.message); }
      const changes = listChanges().filter(c => c.folder !== 'archived');
      out(JSON.stringify({ changes: changes.flatMap(c => chgLessons(c).map(l => ({ ...l, id: c.id }))), commits: commitLessons(), unreviewed: changes.filter(c => lessonsSummary(c).unreviewed).map(c => c.id), registry: { lessons: reg.lessons, rules: reg.rules, check: checkRules(reg) } }, null, 2));
      return;
    }
    try { registryCommand([]); return; } catch (e) { fail(e.message); }
  }
  if (args[0] === 'preview') {
    try {
      if (!args[1] || !args[2]) throw new Error('Uso: lessons preview LSN-NNN|CHG-ID#n <destino> [--json]');
      const p = previewLesson(args[1].toUpperCase(), args[2]);
      if (args.includes('--json')) out(JSON.stringify(p));
      else {
        out(`${p.key} → ${p.target}\n${p.scope}\nMotivo: ${p.reason}\nRegla: ${p.rule || '—'}\n${p.conflicts.length ? 'Conflictos: ' + p.conflicts.join('; ') : p.diff || 'La regla ya existe; no se duplicará.'}`);
        if (p.token) out(`\nPara aceptar exactamente esta propuesta:\nteam lessons accept ${p.key} ${p.target} --proposal ${p.token}`);
      }
      return;
    } catch (e) { fail(e.message); }
  }
  if (args[0] === 'accept') return decideLesson(args.slice(1), true);
  if (args[0] === 'discard') return decideLesson(args.slice(1), false);
  if (args.includes('--from-commits')) return fromCommits(args);
  if (!fs.existsSync(BK)) fail('No existe docs/backlog/. Ejecuta primero: team init');
  if (args.includes('--json')) {
    const changes = listChanges().filter(c => c.folder !== 'archived');
    out(JSON.stringify({
      changes: changes.flatMap(c => chgLessons(c).map(l => ({ ...l, id: c.id }))),
      commits: commitLessons(),
      unreviewed: changes.filter(c => lessonsSummary(c).unreviewed).map(c => c.id),
    }, null, 2));
    return;
  }
  const all = listChanges().filter(c => c.folder !== 'archived').map(c => ({ c, ...lessonsSummary(c) }));
  const pending = all.flatMap(x => x.items.filter(l => !l.target).map(l => ({ ...l, id: x.c.id })));
  const unreviewed = all.filter(x => x.unreviewed).map(x => x.c.id);
  const done = all.reduce((s, x) => s + x.items.filter(l => l.target).length, 0);
  out(`Por incorporar: ${pending.length} · Incorporadas: ${done}`);
  pending.forEach(l => out(`  ${l.id}  ${l.role ? `(${l.role}) ` : ''}${l.text}`));
  if (pending.length) out('Al incorporar una, agrega al final de su línea en §9: → docs/ARCHIVO.md');
  if (unreviewed.length) out(`Cerrados sin revisar: ${unreviewed.join(', ')}`);
  const fc = commitLessons();
  if (fc.length) {
    const p = fc.filter(l => l.decision === 'pendiente');
    out(`\nDesde commits: ${p.length} por decidir · ${fc.filter(l => l.decision === 'incorporada').length} incorporadas · ${fc.filter(l => l.decision === 'descartada').length} descartadas`);
    p.forEach(l => out(`  ${l.id}  ${l.text}`));
    if (p.length) out('Revisa: team lessons preview LSN-NNN docs/ARCHIVO.md · team lessons discard LSN-NNN "motivo"');
  }
}
function closedDate(text) {
  const value = /\*\*Cerrado:\*\*[ \t]*(\d{4}-\d{2}-\d{2})(?=\s|$|·)/.exec(text.split(/^## /m)[0])?.[1];
  if (!value) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
function snapshot() {
  const base = { project: path.basename(ROOT), root: ROOT, version: VERSION, copyVersion: copyVersion(ROOT) };
  if (!fs.existsSync(BK)) return { ...base, initialized: false, changes: [] };
  return {
    ...base,
    initialized: true,
    changes: listChanges().map(c => ({
      id: c.id, legacyId: c.legacyId, author: c.author, dependsOn: c.dependsOn, title: c.title, state: c.state, level: c.level, folder: c.folder, model: c.model,
      file: rel(c.file), done: c.done, total: c.total, closedAt: closedDate(c.text),
      tasks: c.tasks.map(t => ({
        id: (/^(T\d+)/.exec(t[2]) || [])[1] || '',
        title: t[2].split('—')[0].replace(/^T\d+\s*·\s*/, '').trim(),
        resp: canonicalRole((/Resp:\s*([^—]+)/.exec(t[2]) || [])[1]?.trim() || ''),
        done: t[1] !== ' ',
      })),
      roles: roles(c),
      lessons: lessonsSummary(c),
      log: (sectionBody(c.text, 8) || '').split(/\r?\n/).filter(l => l.startsWith('- ')).slice(-5).map(l => l.slice(2)),
      next: nextStep(c),
      ...stageOf(c),
      allowed: flowOf(c),
      deviations: (sectionBody(c.text, 9) || '').split('\n').filter(l => /DESVIACIÓN/.test(l)).map(l => l.replace(/^- /, '').trim()),
    })),
  };
}
function nextCommand(idArg) {
  if (idArg) { const c = find(idArg); const w = openDependencies(c); out(`${c.id} · ${c.title} · ${c.state}\n  Sigue: ${nextStep(c) || 'nada; está terminado.'}${w.length && c.state !== 'Cerrado' ? `\n  ⏳ Depende de: ${w.join(', ')}` : ''}`); return; }
  if (!fs.existsSync(BK)) fail('No existe docs/backlog/. Ejecuta primero: team init');
  const active = listChanges().filter(c => !['done', 'archived'].includes(c.folder));
  if (!active.length) { out('Nada pendiente.'); return; }
  active.forEach(c => { const w = openDependencies(c); out(`${c.id}  ${c.state.padEnd(16)} ${nextStep(c)}${w.length ? ` · ⏳ espera ${w.join(', ')}` : ''}`); });
}
function summary() {
  const profile = loadProfile();
  out(`team ${VERSION}${profile?.alias || profile?.nombre ? ` · hola, ${profile.alias || profile.nombre}` : ''}`);
  if (!profile) out('Aún no sabemos cómo llamarte: team profile set alias="…" rol="…" detalle=breve');
  if (!fs.existsSync(BK)) { out('\nEste repo aún no usa el equipo. Para instalarlo: team init'); out('Ver todos los comandos: team help'); return; }
  const all = listChanges();
  const active = all.filter(c => !['done', 'archived'].includes(c.folder));
  const closed = all.filter(c => c.folder === 'done').length;
  out(`${path.basename(ROOT)}: ${active.length} activo(s), ${closed} cerrado(s)`);
  if (!active.length) out('\nNada pendiente. Para empezar: /team quiero …');
  active.forEach(c => out(`\n${c.id}  ${c.level}  ${c.state}  ${c.done}/${c.total}  ${c.title}\n  Sigue: ${nextStep(c)}`));
  outdatedWarning();
  out('\nVer todos los comandos: team help');
}
function help(topic) {
  if (topic === 'flujo' || topic === 'flow') { out(FLOW); return; }
  if (topic && HELP[topic]) { const [u, d, e] = HELP[topic]; out(`${u}\n\n${d}\n\nEjemplo:\n  ${e}`); return; }
  if (topic) out(`Comando desconocido: ${topic}\n`);
  out('team — CLI del equipo de skills   (team <comando>, o node .claude/team.mjs <comando>)\n');
  const groups = [['Instalar y ver', ['init', 'ui', 'status', 'plan', 'next', 'flow', 'agents', 'eval', 'runs', 'beat', 'lessons', 'show', 'context', 'compatibility', 'help']], ['Crear', ['quick', 'new', 'level']], ['Especificar', ['validate', 'critique', 'proposal', 'approve', 'revise']], ['Implementar', ['start', 'scope', 'loop', 'verify', 'reopen', 'activity', 'handoff', 'resume']], ['Terminar', ['close', 'archive']], ['Proyectos', ['update', 'migrate', 'projects', 'profile']]];
  for (const [g, cmds] of groups) { out(g); cmds.forEach(k => out(`  ${HELP[k][0].padEnd(52)} ${HELP[k][1].split(/[.:] /)[0].replace(/\.$/, '').slice(0, 70)}`)); out(''); }
  out('Más detalle: help <comando>  ·  Qué usar según la tarea: help flujo');
}

// ---------- comandos ----------
const [cmd, ...args] = process.argv.slice(2);
const needInit = () => { if (!fs.existsSync(BK)) fail('No existe docs/backlog/. Ejecuta primero: node .claude/team.mjs init'); };

switch (cmd) {
  case 'compatibility': compatibilityCommand(args); break;
  case 'context': contextCommand(args); break;
  case 'init': init(); break;

  case 'new':
  case 'quick': {
    needInit();
    const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
    const skip = new Set(); ['--level', '--model', '--depends', '--key'].forEach(k => { const i = args.indexOf(k); if (i >= 0) { skip.add(i); skip.add(i + 1); } });
    const title = args.filter((a, i) => !skip.has(i) && !a.startsWith('--')).join(' ').trim();
    if (!title) fail(`Uso: ${cmd} "Título" ${cmd === 'new' ? '[--level S|M|L] ' : ''}[--key MODULO-FUNCION] [--model perfil] [--depends ID,ID]`);
    const rawKey = flag('--key');
    const key = rawKey === undefined ? keyFromTitle(title) : String(rawKey).trim().toUpperCase().replace(/_/g, '-');
    if (!isValidKey(key)) fail(`Clave inválida: «${rawKey}». Usa de 1 a 6 palabras en mayúsculas separadas por guion, máximo 40 caracteres (ej. MEALS-CREATE-BUTTON).`);
    const level = cmd === 'quick' ? 'XS' : (flag('--level') || 'M').toUpperCase();
    if (cmd === 'new' && !['S', 'M', 'L'].includes(level)) fail('--level debe ser S, M o L (para XS usa quick).');
    const model = flag('--model') || { XS: 'rapido', S: 'estandar', M: 'estandar', L: 'razonamiento' }[level];
    if (cmd === 'quick') {
      const active = listChanges().filter(x => x.state === 'En desarrollo');
      if (active.length && !args.includes('--force')) fail(`Ya hay un cambio En desarrollo: ${active.map(x => x.id).join(', ')}. Termínalo o usa --force.`);
    }
    const deps = (flag('--depends') || '').split(',').map(s => s.trim()).filter(Boolean);
    deps.forEach(d => find(d));
    // CHG-059: ID sin numeración compartida (fecha + clave + sufijo al azar). Nunca max+1. La carpeta es el ID.
    const id = newChangeId(key);
    const folder = cmd === 'quick' ? 'in-progress' : 'to-do';
    const dir = path.join(BK, folder, id);
    fs.mkdirSync(dir, { recursive: true });
    const meta = { author: gitAuthor(), depends: deps.map(d => find(d).id) };
    fs.writeFileSync(path.join(dir, 'CHANGE.md'), cmd === 'quick' ? quickTemplate(id, title, model, meta) : changeTemplate(id, title, level, model, meta));
    writeSectionBaseline(id, fs.readFileSync(path.join(dir, 'CHANGE.md'), 'utf8'));
    out(`✔ ${id} (${level}, modelo ${model}) → ${rel(path.join(dir, 'CHANGE.md'))}`);
    const short = (listChanges().some(x => x.key === key && x.id !== id) ? id.slice(15) : key).toLowerCase();
    out(`  Puedes referirte a él como ${short} (team show ${short}).${rawKey === undefined ? ' Clave tomada del título; elige otra con --key MODULO-FUNCION.' : ''}`);
    if (cmd === 'quick') out(`  Ya está En desarrollo: implementa y luego "close ${id}".`);
    break;
  }

  case 'level': {
    const c = find(args[0]); const lv = (args[1] || '').toUpperCase();
    if (!['S', 'M', 'L'].includes(lv)) fail('Uso: level CHG-ID S|M|L');
    requireTransition(c, 'level');
    let t = c.text.replace(/^\*\*Nivel:\*\*.*$/m, `**Nivel:** ${lv}`);
    t = addHistory(t, `Nivel ${c.level} → ${lv}`);
    save(c, t);
    out(`✔ ${c.id} ahora es nivel ${lv}.` + (lv !== 'S' && c.level === 'S' ? ' Agrega las secciones §2-§6 que falten.' : ''));
    break;
  }

  case 'activity': activityCommand(args); break;
  case 'proposal': proposalCommand(args); break;
  case 'runs': runsCommand(args); break;
  case 'timeline': timelineCommand(args); break;
  case 'beat': beatCommand(args); break;
  case 'handoff': handoffCommand(args); break;
  case 'flow': flowCommand(args); break;
  case 'scope': scopeCommand(args); break;
  case 'agents': agentsCommand(args); break;
  case 'eval': evalCommand(args); break;
  case 'resume': resumeCommand(args); break;
  case '__beat': beatLoop(args[0], args[1]); break;
  case 'next': nextCommand(args[0]); break;
  case 'profile': profileCommand(args); break;

  case 'lessons': lessonsCommand(args); break;
  case 'plan': planCommand(args); break;
  case 'migrate': migrateChangesCommand(args); break;

  case 'status': {
    if (args.includes('--json')) { out(JSON.stringify(snapshot(), null, 2)); break; }
    needInit();
    const all = listChanges();
    const show = args.includes('--all') ? FOLDERS : FOLDERS.filter(f => f !== 'archived');
    for (const f of show) {
      const items = all.filter(c => c.folder === f);
      out(`\n${f}/ (${items.length})`);
      items.forEach(c => out(`  ${c.id.padEnd(15)} ${c.level.padEnd(2)} ${c.state.padEnd(16)} ${String(c.done + '/' + c.total).padEnd(6)} ${c.title}`));
    }
    const bad = all.filter(c => STATES[c.state] !== c.folder);
    if (bad.length) out(`\n⚠ Estado y carpeta no coinciden en: ${bad.map(c => c.id).join(', ')} (ejecuta validate).`);
    const pendingMigration = all.filter(c => c.legacy && ['to-do', 'in-progress'].includes(c.folder));
    if (pendingMigration.length) out(`\n⚠ Cambios abiertos con numeración antigua: ${pendingMigration.map(c => c.id).join(', ')}. Conviértelos con: team migrate`);
    outdatedWarning();
    break;
  }

  case 'update': update(args); break;

  case 'ui': {
    const panel = path.join(path.dirname(SELF), 'team-ui.mjs');
    if (!fs.existsSync(panel)) fail('El panel solo está en la instalación global. Usa el comando: team ui');
    const { startPanel } = await import(pathToFileURL(panel).href);
    const i = args.indexOf('--port');
    startPanel({ cli: SELF, projects: loadProjects, version: VERSION, port: i >= 0 ? +args[i + 1] : 4599, open: !args.includes('--no-open'), browser: args.includes('--browser'), log: out });
    break;
  }

  case 'projects': projectsCommand(args); break;

  case 'show': { const c = find(args[0]); out(rel(c.file)); out(`${c.id} · ${c.title} · ${c.level} · ${c.state} · modelo ${c.model} · tareas ${c.done}/${c.total}`); c.tasks.filter(t => t[1] === ' ').forEach(t => out(`  [ ] ${t[2].split('—')[0].trim()}`)); break; }

  case 'validate': {
    needInit();
    const list = args[0] ? [find(args[0])] : listChanges().filter(c => c.folder !== 'archived');
    let bad = 0;
    // Un Borrador se valida con las reglas de approve, para ver antes lo que impediría aprobarlo.
    for (const c of list) { const r = validate(c, { forApproval: c.state === 'Borrador' }); out(`— ${c.id}`); report(c, r); if (r.errors.length) bad++; }
    if (!list.length) out('No hay cambios.');
    process.exit(bad ? 1 : 0);
  }

  case 'approve': {
    const c = find(args[0]);
    const version = approvalOf(c);
    // Reaprobar: solo un Aprobado cuya especificación cambió desde la versión registrada.
    const again = c.state === 'Aprobado' && version.drift;
    if (c.state !== 'Borrador' && !again) fail(c.state === 'Aprobado' ? `${c.id} ya está Aprobado y su especificación no cambió.` : `${c.id} está en "${c.state}"; solo se aprueba un Borrador.`);
    const r = validate({ ...c, state: 'Borrador', folder: 'to-do' }, { forApproval: true });
    if (r.errors.length) { report(c, r); fail(`${c.id} no se puede aprobar todavía.`); }
    // CHG-051: --reviewed key=hash,… prueba que se revisaron todas las partes de esta versión.
    let reviewedNote = '';
    const ri = args.indexOf('--reviewed');
    if (ri !== -1) {
      const given = Object.fromEntries((args[ri + 1] || '').split(',').filter(Boolean).map(x => x.split('=')));
      const parts = proposalOf(c).parts || [];
      const stale = parts.filter(p => given[p.key] !== p.hash);
      if (!parts.length || stale.length) fail(`La revisión por partes no corresponde a la versión actual. Revisa de nuevo: ${stale.map(p => p.title).join(', ') || 'todas'}.`);
      reviewedNote = ` · revisado por partes ${parts.length}/${parts.length}`;
    }
    let t = setState(c.text, 'Aprobado'); t = setDate(t, 'Aprobado', today());
    t = setApprovedVersion(t, version.current);
    t = addHistory(t, `${again ? 'Reaprobado' : 'Aprobado'} por ${actorName()} (Compuerta 2) · versión ${version.current.slice(0, 12)}${reviewedNote}`);
    save(c, t); out(`✔ ${c.id} ${again ? 'Reaprobado' : 'Aprobado'} · versión ${version.current.slice(0, 12)}. Siguiente: /developer ${c.id}`);
    r.warnings.forEach(w => out(`⚠ ${w}`));
    break;
  }

  case 'revise': {
    const c = find(args[0]);
    const pi = args.indexOf('--part');
    const partKey = pi !== -1 ? args[pi + 1] : null;
    const rest = args.slice(1).filter((_, n) => pi === -1 || (n + 1 !== pi && n + 1 !== pi + 1));
    const why = rest.join(' ').replace(/\s+/g, ' ').trim().replace(/[?¿\s]+$/, '').replace(/^¿/, '');
    if (!why) fail('Uso: revise CHG-ID "qué hay que ajustar" [--part clave]');
    if (!['Borrador', 'Aprobado'].includes(c.state)) fail(`${c.id} está en "${c.state}"; solo se piden ajustes antes de iniciar (Borrador o Aprobado).`);
    let label = '';
    if (pi !== -1) {
      const part = (proposalOf(c).parts || []).find(p => p.key === partKey);
      if (!part) fail(`Parte desconocida: ${partKey || '(vacía)'}. Usa una de: ${(proposalOf(c).parts || []).map(p => p.key).join(', ')}.`);
      label = ` · ${part.title}`;
    }
    let t = c.text.replace(/\s*$/, '') + `\n- ¿Ajuste pedido (${today()})${label}: ${why}?\n`;
    if (c.state === 'Aprobado') { t = removeApprovedVersion(setDate(setState(t, 'Borrador'), 'Aprobado', '—')); }
    t = addHistory(t, `Ajustes pedidos${c.state === 'Aprobado' ? ' → vuelve a Borrador' : ''}`);
    save(c, t);
    out(`✔ ${c.id} queda en Borrador con un ajuste pendiente en §9. Respóndelo ("→ decisión") antes de aprobar.`);
    break;
  }

  case 'start': {
    const c = find(args[0]);
    if (c.state === 'En desarrollo') { out(`${c.id} ya está En desarrollo.`); break; }
    // CHG-050: solo se inicia la versión aprobada (comprobación de la tabla). Los CHG aprobados antes de registrar versiones solo avisan.
    requireTransition(c, 'start', { force: args.includes('--force') });
    if (!approvalOf(c).approved) out(`⚠ ${c.id} se aprobó antes de registrar versiones: no se puede comprobar que la especificación sea la aprobada.`);
    let t = setState(c.text, 'En desarrollo'); t = addHistory(t, 'Movido a in-progress/ (En desarrollo)');
    const dir = save(c, t, 'in-progress'); out(`✔ ${c.id} En desarrollo → ${rel(dir)}`);
    break;
  }

  case 'verify': {
    const c = find(args[0]);
    requireTransition(c, 'verify');
    contextGate(c, false);
    // CHG-056: las pruebas las ejecuta el CLI; solo avanza en verde. El resultado queda en §8 aunque falle.
    const tests = changeTests(c, args, 'verify');
    if (tests.command && tests.exit !== 0) { save(c, withTestsRecord(c.text, tests)); fail(redFailure(tests)); }
    let t = setState(withTestsRecord(c.text, tests), 'En verificación'); t = addHistory(t, `Implementación terminada → En verificación · ${testsLine(tests)}`);
    save(c, t); out(`✔ ${c.id} En verificación · ${testsLine(tests)}. Siguiente: /qa-tester verificación de ${c.id}`);
    break;
  }

  case 'reopen': {
    const c = find(args[0]);
    requireTransition(c, 'reopen');
    const why = args.slice(1).join(' ') || 'verificación fallida';
    let t = setState(clearContextReviews(c), 'En desarrollo'); t = addHistory(t, `Reabierto: ${why}`);
    save(c, t); out(`✔ ${c.id} vuelve a En desarrollo.`);
    break;
  }

  case 'close': {
    const c = find(args[0]);
    const fi = args.indexOf('--force');
    if (fi !== -1) {
      const why = args.slice(fi + 1).join(' ').trim();
      if (!why) fail('Uso: close CHG-ID --force "motivo"');
      requireTransition(c, 'force');
      const pending = c.tasks.filter(t => t[1] === ' ');
      let t = c.text.replace(/^- \[ \] (.*)$/gm, (m, line) => /<!--/.test(line) ? m : `- [x] ${line} (cerrada por el usuario sin verificar)`);
      t = setState(t, 'Cerrado'); t = setDate(t, 'Cerrado', today());
      t = addHistory(t, `Cerrado por ${actorName()} sin verificación${pending.length ? ` (pendientes: ${pending.map(x => (/^(T\d+)/.exec(x[2]) || [])[1]).join(', ')})` : ''}: ${why} → done/`);
      const dir = save(c, t, 'done'); out(`✔ ${c.id} Cerrado por el usuario → ${rel(dir)}`);
      saveTimelineAfterTransition(c.id);
      if (!lessonsOf(c).declared) out(`⚠ ${c.id} no declara lecciones. Agrega en §9 "LECCIÓN(rol): texto", o "LECCIÓN: ninguna" si no hubo.`);
      break;
    }
    requireTransition(c, 'close');
    contextGate(c, c.level !== 'XS');
    // CHG-056: se cierra con pruebas vigentes. Si el código cambió desde verify (o no hubo verify), se vuelven a ejecutar.
    const previous = testsOf(c);
    const current = !args.includes('--skip-tests') && previous && (testsGreen(previous) || (previous.none && !testCommandOf(c))) && sameCode(previous.code, codeState(c));
    const tests = current ? null : changeTests(c, args, 'close');
    if (tests?.command && tests.exit !== 0) { save(c, withTestsRecord(c.text, tests)); fail(redFailure(tests).replace('antes de verificar', 'antes de cerrar')); }
    const note = tests ? testsLine(tests) : `pruebas vigentes de ${previous.verb} (${previous.at.slice(0, 16).replace('T', ' ')})`;
    let t = setState(tests ? withTestsRecord(c.text, tests) : c.text, 'Cerrado'); t = setDate(t, 'Cerrado', today()); t = addHistory(t, `Cerrado por ${actorName()} (Compuerta 3) ·${note} → done/`);
    const dir = save(c, t, 'done'); out(`✔ ${c.id} Cerrado · ${note} → ${rel(dir)}`);
    saveTimelineAfterTransition(c.id);
    if (!lessonsOf(c).declared) out(`⚠ ${c.id} no declara lecciones. Agrega en §9 "LECCIÓN(rol): texto", o "LECCIÓN: ninguna" si no hubo.`);
    break;
  }

  case 'archive': {
    const c = find(args[0]);
    if (c.folder === 'archived') { out(`${c.id} ya está archivado.`); break; }
    requireTransition(c, 'archive');
    const why = args.slice(1).join(' ');
    if (!why) fail('Uso: archive CHG-ID "motivo"');
    const state = c.state === 'Cerrado' ? 'Archivado' : 'Descartado';
    let t = setState(c.text, state); t = addHistory(t, `${state}: ${why}`);
    const dir = save(c, t, 'archived'); out(`✔ ${c.id} ${state} → ${rel(dir)}`);
    break;
  }

  case 'critique': {
    const c = find(args[0]);
    if (!['Borrador', 'Aprobado'].includes(c.state)) fail(`${c.id} está en "${c.state}"; la crítica es antes de implementar.`);
    const prompt = critiquePrompt(c);
    if (args.includes('--dry-run')) { out(prompt); break; }
    const before = (c.text.match(/CRÍTICO:/g) || []).length;
    const cfgCritique = loadConfig();
    startRun('critique', c.id, cfgCritique);
    const code = runAgent(cfgCritique, prompt);
    if (code !== 0) fail(`El agente terminó con código ${code}.`);
    const after = find(c.id);
    const added = after.text.split('\n').filter(l => l.includes('CRÍTICO:')).slice(before);
    out(added.length ? `\nObservaciones del crítico (${c.id} §9):\n` + added.join('\n') : 'El crítico no agregó observaciones.');
    if (added.some(l => /\?\s*$/.test(l))) out('\nResponde cada pregunta en §9 (agrega "→ decisión" al final de la línea) antes de approve.');
    break;
  }

  case 'loop': {
    const flag = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
    loop(args[0], { batch: flag('--batch'), tries: flag('--tries'), dryRun: args.includes('--dry-run') });
    break;
  }

  case undefined: summary(); break;

  case '--version':
  case '-v':
    out(VERSION);
    break;

  case 'help':
  case '--help':
  case '-h':
    help(args[0]);
    break;

  default:
    help(cmd);
    process.exit(1);
}
