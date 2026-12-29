<!-- team:start -->
## Cómo trabaja este repo (equipo de skills)
- Lineamientos: `docs/PRODUCT.md`, `docs/ARCHITECTURE.md`, `docs/UX-DESIGN.md`, `docs/UI-DESIGN.md`, `docs/UX-WRITING.md`, `docs/TESTING.md`, `docs/DOCUMENTATION.md`. Respétalos siempre.
- Contexto: al iniciar conversación carga reglas comunes e índice con `node .claude/team.mjs context`; después comprueba `context --index --json` y reutiliza contenido vigente. Selecciona secciones pertinentes y lecciones por tarea. Registra fuentes y evidencia con `team context record/evidence`; QA contrasta originales y registra `team context review`. Tras compactación vuelve a cargar contexto. Si el CLI antiguo no tiene context, lee los originales completos.
- Hallazgos por rol: `docs/backlog/*.md`. Cambios a implementar: `docs/backlog/{to-do,in-progress,done,archived}/CHG-ID-*/CHANGE.md`.
- Punto de entrada para el usuario: la skill `team` (Claude Code: `/team` · Codex: `$team`) elige el rol.
- Ruta predeterminada: en este proyecto, toda solicitud de cambio sin skill explícita entra por Team; lee su SKILL.md y coordina el cambio sin exigir su invocación. Las consultas generales se responden normalmente. Una skill explícita conserva su destino y las compuertas de Team.
- OpenSpec solo participa por petición explícita del usuario; su presencia no activa su flujo. Conserva el CHG y las aprobaciones de Team, referencia sus documentos sin duplicar tareas ni estados. Si otras instrucciones exigen una ruta automática distinta, presenta la contradicción antes de actuar; no la resuelvas por orden de lectura.
- Todo cambio de código pasa por un CHG aprobado: la skill `team` lo especifica y `developer` lo implementa (Claude Code: `/nombre` · Codex: `$nombre` · Gemini: pide usar la skill por su nombre).
- Estados, IDs y movimientos SOLO con `node .claude/team.mjs` (`help` para ver todo). Los IDs son `CHG-AAAA-MM-DD-CLAVE-xx` (fecha, clave del módulo y la función, sufijo al azar; sin numeración compartida, seguros entre ramas); el estado de los cambios se consulta con `team plan` y `docs/TEAM_PLAN.md` es solo roadmap. `loop` y `critique` son opcionales y solo los inicia el usuario. Modelos por perfil: `docs/TEAM_MODELS.md`.
- Regla para cualquier agente: no edites archivos fuera de `docs/` si no hay un CHG "En desarrollo" (`node .claude/team.mjs status`). En Claude Code lo impone un hook (`.claude/hooks/team-guard.mjs`); donde no hay hook (Cowork, Codex, Gemini) ejecuta `node .claude/team.mjs status` antes de editar fuera de `docs/` y, sin un CHG En desarrollo, no edites. Nunca la desactives sin permiso del usuario.
- Señal de vida: en Claude Code el arnés anota la sesión (hook `.claude/hooks/team-beat.mjs`). En Cowork, Codex o Gemini avisa con `node .claude/team.mjs beat --tool <herramienta>` al empezar, `--state esperando` al devolver el turno y `--state fin` al terminar (`team help beat`).
- Si el perfil dice `workspace: cowork` (`node .claude/team.mjs profile --json`), la persona no tiene terminal: nunca le pidas ejecutar comandos; hazlo tú o indícale el botón del panel (`team ui`).
<!-- team:end -->

## Versión y release
Cuando un cambio esté implementado, verificado por QA y aceptado por el usuario, actualiza la versión y publica el release en GitHub. El cambio no está completo hasta entonces. Aprobar la especificación no dispara el release.
1. **Número:** fecha del release, `AÑO.MES.DÍA` (ej. `2026.12.29`). Si ya hay un release ese día, agrega `.2`, `.3`, etc.
2. **Archivos:** pon el mismo número en `src/pptx2web/__init__.py` (`__version__`) y en `pyproject.toml` (`version`).
3. **Compilar:** ejecuta `packaging/build.ps1`. Si falla o no genera el instalador, no publiques y avisa al usuario.
4. **Commit:** haz commit y push del cambio y de la versión antes de crear el tag.
5. **Release:** créalo sobre ese commit con el tag `v<versión>` (ej. `v2026.12.29`, sin punto después de la `v`). Adjunta `dist/pptx2web-setup-<versión>.exe` y todo `dist/release-assets/`.
