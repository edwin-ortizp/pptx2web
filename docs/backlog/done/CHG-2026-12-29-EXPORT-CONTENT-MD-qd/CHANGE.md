# CHG-2026-12-29-EXPORT-CONTENT-MD-qd · Archivo content.md en cada exportación
**Estado:** Cerrado
**Nivel:** M
**Modelo sugerido:** estandar
<!-- Estados, nivel e ID se cambian SOLO con node .claude/team.mjs. Modelo: un perfil de docs/TEAM_MODELS.md. Depende de: IDs de otros CHG separados por comas. -->
**Creado:** 2026-12-29 13:23 · **Aprobado:** 2026-12-29 · **Cerrado:** 2026-12-29
**Autor:** edwin-ortizp
**Depende de:** —
**Relacionado:** —
**Versión aprobada:** 83c05fc33270b5864c2fc6c7cff4756c4a79aab836852e322e98e835b815fe7b

## 0. En palabras simples
- Qué vas a ver distinto: cada exportación trae un archivo `content.md` con todo el texto de la presentación, diapositiva por diapositiva.
- Cómo comprobarlo tú: exporta un `.pptx` y abre `content.md` en la carpeta de salida; hay una sección `## sNN · título` por diapositiva.

## 1. Resumen
Se genera `content.md` en la raíz de cada exportación para revisar y completar el contenido sin abrir el editable. Conserva viñetas, tablas y notas, e incluye texto que hoy se pierde: SmartArt, gráficas y texto alternativo. El player y `manifest.json` no cambian. El usuario aprobó el plan el 2026-12-29.

## 2. Producto (product-manager)
- Problema / usuario: quien mantiene el curso necesita revisar el texto sin abrir PowerPoint.
- Incluye: encabezado YAML (`deck`, `title`, `slide_count`, `generator`, `exported_at`), una sección por diapositiva, viñetas con nivel, tablas, SmartArt, título y categorías de gráficas, texto alternativo de imágenes y notas.
- No incluye: cambios en el player o en lo que ve el estudiante, quitar `manifest.json`, OCR, gráficas nuevas (cascada, embudo, mapa: solo avisan).
- Criterios de aceptación (Dado/Cuando/Entonces):
  1. Dado un `.pptx` de 17 diapositivas, cuando se exporta, entonces `content.md` tiene 17 secciones `## sNN · …` en orden.
  2. Dada una diapositiva con viñetas en dos niveles y una tabla, entonces salen con su sangría y como tabla Markdown.
  3. Dada una diapositiva con SmartArt o gráfica, entonces su texto aparece en su sección.
  4. Dada una diapositiva que es solo imagen, entonces su sección trae `_(sin texto)_`.
  5. Dada una diapositiva con notas y `[actividad: …]`, entonces salen las notas en `> **Notas:**` y no la línea de actividad.
  6. Las pruebas nuevas y las existentes pasan.

## 3. UX/UI
### 3.1 Experiencia (ux-designer)
No aplica — no cambia ninguna interfaz; solo se agrega un archivo a la salida.

### 3.2 Visual (ui-designer)
No aplica — no cambia ninguna interfaz.

### 3.3 Escritura (ux-writer)
No aplica — los textos fijos (`(sin título)`, `_(sin texto)_`, `> **Notas:**`) vienen del formato de referencia del usuario.

## 4. Diseño técnico (software-architect)
- Archivos a crear / modificar: `src/pptx2web/content.py` (nuevo), `src/pptx2web/metadata.py`, `src/pptx2web/pipeline.py`, `pyproject.toml`, `README.md`, `tests/test-content.py` (nuevo), `tests/fixtures/content-sample.pptx` (nuevo), `tests/test_diagnostics.py`
- Enfoque y patrones a seguir: módulo sin COM, probable en CI. `pipeline.convert` lo llama antes de `packager.package` para que entre en el ZIP. Las notas reutilizan el filtro de `metadata.py`, con un refactor que no cambia su salida.
- Decisiones: `deck` es el nombre del `.pptx` en kebab-case. Con menos de 8 palabras propias se conserva el texto y se agrega `_(sin texto)_`; no cuentan notas, texto alternativo, pie, fecha ni número. Sin título se usa la primera línea, sin repetirla. Orden: título y luego el orden de los objetos.
- Riesgos y mitigación: un elemento ilegible no debe tumbar la exportación; se omite con un aviso que nombra la diapositiva.
- Qué NO tocar: `player/`, `packager.py`, el contenido de `manifest.json` y `search_text`.

## 5. Pruebas (qa-tester)
| Caso | Tipo | Nivel | Test |
|---|---|---|---|
| 17 secciones en orden y encabezado YAML | Feliz | Integración | `tests/test-content.py` |
| Viñetas de dos niveles, tabla, SmartArt y gráfica | Feliz | Unidad | `tests/test-content.py` con `content-sample.pptx` |
| Solo imagen, sin título, menos de 8 palabras | Borde | Unidad | `tests/test-content.py` |
| Notas con actividad y con quiz | Borde | Unidad | `tests/test-content.py` |
| Elemento ilegible: avisa y sigue | Error | Unidad | `tests/test-content.py` |
- Comando para verificar: `python -m pytest -q`
- Regresión a vigilar: `manifest.json` y notas del player sin cambios. Antes de empezar falla `test_conversion_snapshot_and_busy_requests` (su resumen simulado no tiene `activities`); se corrige la prueba, no la app.

## 6. Documentación (tech-writer)
- Docs a actualizar: `README.md`, nota corta sobre `content.md`.

<!-- team:context:tracking -->
## 7. Tareas
- [x] T1 · La exportación genera content.md con encabezado, secciones, párrafos y notas — Resp: developer — Archivos: src/pptx2web/content.py, src/pptx2web/metadata.py, src/pptx2web/pipeline.py, pyproject.toml, tests/test-content.py, tests/test_diagnostics.py — Hecho cuando: un deck de 17 diapositivas da 17 secciones y la suite pasa
- [x] T2 · Las viñetas y tablas conservan su estructura — Resp: developer — Archivos: src/pptx2web/content.py, tests/test-content.py, tests/fixtures/content-sample.pptx — Hecho cuando: dos niveles de viñetas y una tabla salen en Markdown
- [x] T3 · Aparece el texto de SmartArt, gráficas e imágenes — Resp: developer — Archivos: src/pptx2web/content.py, tests/test-content.py, tests/fixtures/content-sample.pptx — Hecho cuando: su texto sale en la sección de su diapositiva
- [x] T4 · El README explica content.md — Resp: developer — Archivos: README.md — Hecho cuando: la nota está en el README
- [x] T5 · Verificar los criterios de aceptación con una exportación real — Resp: qa-tester — Hecho cuando: los seis criterios se cumplen

## 8. Bitácora de implementación (developer)

<!-- team:context:record
{
  "version": 1,
  "project": "C:\\laragon\\www\\pptx2web",
  "change": "CHG-2026-12-29-EXPORT-CONTENT-MD-qd",
  "selectors": [],
  "missing": [
    "docs/PRODUCT.md",
    "docs/ARCHITECTURE.md",
    "docs/UX-DESIGN.md",
    "docs/UI-DESIGN.md",
    "docs/UX-WRITING.md",
    "docs/SECURITY.md",
    "docs/PERFORMANCE.md",
    "docs/TESTING.md",
    "docs/DOCUMENTATION.md"
  ],
  "entries": []
}
-->


- 2026-12-29T18:23:35.253Z — Sesión 5a888664-15bc-45e8-abd2-ef7b8623e985 · developer · Claude Code · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoic2Vzc2lvbiIsInNlc3Npb24iOiI1YTg4ODY2NC0xNWJjLTQ1ZTgtYWJkMi1lZjdiODYyM2U5ODUiLCJyb2xlIjoiZGV2ZWxvcGVyIiwidG9vbCI6IkNsYXVkZSBDb2RlIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjIzOjM1LjI1M1oiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:10.891Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T1 · En curso — Implementación · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUMSIsInN0YXRlIjoiRW4gY3Vyc28iLCJtZXNzYWdlIjoiSW1wbGVtZW50YWNpw7NuIiwidmVyaWZpY2F0aW9uIjoiIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjEwLjg5MVoiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.015Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T1 · Terminada — content.md se genera en cada exportación · Verificación: pytest: 116 pasan; exportación real de 17 diapositivas con 17 secciones · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUMSIsInN0YXRlIjoiVGVybWluYWRhIiwibWVzc2FnZSI6ImNvbnRlbnQubWQgc2UgZ2VuZXJhIGVuIGNhZGEgZXhwb3J0YWNpw7NuIiwidmVyaWZpY2F0aW9uIjoicHl0ZXN0OiAxMTYgcGFzYW47IGV4cG9ydGFjacOzbiByZWFsIGRlIDE3IGRpYXBvc2l0aXZhcyBjb24gMTcgc2VjY2lvbmVzIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjExLjAxNVoiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.202Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T2 · En curso — Implementación · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUMiIsInN0YXRlIjoiRW4gY3Vyc28iLCJtZXNzYWdlIjoiSW1wbGVtZW50YWNpw7NuIiwidmVyaWZpY2F0aW9uIjoiIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjExLjIwMloiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.352Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T2 · Terminada — Viñetas heredadas, numeración, negritas y tablas · Verificación: test&#95;bullets&#95;and&#95;table y test&#95;numbering&#95;nests pasan · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUMiIsInN0YXRlIjoiVGVybWluYWRhIiwibWVzc2FnZSI6IlZpw7FldGFzIGhlcmVkYWRhcywgbnVtZXJhY2nDs24sIG5lZ3JpdGFzIHkgdGFibGFzIiwidmVyaWZpY2F0aW9uIjoidGVzdF9idWxsZXRzX2FuZF90YWJsZSB5IHRlc3RfbnVtYmVyaW5nX25lc3RzIHBhc2FuIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjExLjM1MloiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.496Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T3 · En curso — Implementación · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUMyIsInN0YXRlIjoiRW4gY3Vyc28iLCJtZXNzYWdlIjoiSW1wbGVtZW50YWNpw7NuIiwidmVyaWZpY2F0aW9uIjoiIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjExLjQ5NloiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.625Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T3 · Terminada — SmartArt, gráficas y texto alternativo · Verificación: pruebas con content-sample.pptx (SmartArt de PowerPoint) pasan · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUMyIsInN0YXRlIjoiVGVybWluYWRhIiwibWVzc2FnZSI6IlNtYXJ0QXJ0LCBncsOhZmljYXMgeSB0ZXh0byBhbHRlcm5hdGl2byIsInZlcmlmaWNhdGlvbiI6InBydWViYXMgY29uIGNvbnRlbnQtc2FtcGxlLnBwdHggKFNtYXJ0QXJ0IGRlIFBvd2VyUG9pbnQpIHBhc2FuIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjExLjYyNVoiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.777Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T4 · En curso — Implementación · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUNCIsInN0YXRlIjoiRW4gY3Vyc28iLCJtZXNzYWdlIjoiSW1wbGVtZW50YWNpw7NuIiwidmVyaWZpY2F0aW9uIjoiIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjExLjc3N1oiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:11.904Z — 5a888664-15bc-45e8-abd2-ef7b8623e985 · T4 · Terminada — Nota en README · Verificación: Revisada en el diff · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjVhODg4NjY0LTE1YmMtNDVlOC1hYmQyLWVmN2I4NjIzZTk4NSIsInRhc2siOiJUNCIsInN0YXRlIjoiVGVybWluYWRhIiwibWVzc2FnZSI6Ik5vdGEgZW4gUkVBRE1FIiwidmVyaWZpY2F0aW9uIjoiUmV2aXNhZGEgZW4gZWwgZGlmZiIsImF0IjoiMjAyNi0xMi0yOVQxODoyODoxMS45MDRaIiwiYWN0b3IiOm51bGx9 -->
- 2026-12-29T18:28:12.181Z — verify: Pruebas en verde: python -m pytest -q → 0 · HEAD fac12e8

- 2026-12-29T18:28:34.935Z — Sesión 42196b1c-6126-4909-84bc-595b93e6e3e8 · qa-tester · Claude Code · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoic2Vzc2lvbiIsInNlc3Npb24iOiI0MjE5NmIxYy02MTI2LTQ5MDktODRiYy01OTViOTNlNmUzZTgiLCJyb2xlIjoicWEtdGVzdGVyIiwidG9vbCI6IkNsYXVkZSBDb2RlIiwiYXQiOiIyMDI2LTEyLTI5VDE4OjI4OjM0LjkzNVoiLCJhY3RvciI6bnVsbH0= -->

- 2026-12-29T18:28:35.073Z — 42196b1c-6126-4909-84bc-595b93e6e3e8 · T5 · En curso — Exportaciones reales con PowerPoint · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjQyMTk2YjFjLTYxMjYtNDkwOS04NGJjLTU5NWI5M2U2ZTNlOCIsInRhc2siOiJUNSIsInN0YXRlIjoiRW4gY3Vyc28iLCJtZXNzYWdlIjoiRXhwb3J0YWNpb25lcyByZWFsZXMgY29uIFBvd2VyUG9pbnQiLCJ2ZXJpZmljYXRpb24iOiIiLCJhdCI6IjIwMjYtMTItMjlUMTg6Mjg6MzUuMDczWiIsImFjdG9yIjpudWxsfQ== -->

- 2026-12-29T18:28:35.245Z — 42196b1c-6126-4909-84bc-595b93e6e3e8 · T5 · Terminada — Los seis criterios se cumplen; verificó la misma sesión que implementó · Verificación: Deck de 17 diapositivas y content-sample.pptx exportados con PowerPoint; suite completa en verde · Reportado por el agente
<!-- team:activity:eyJ2IjoxLCJ0eXBlIjoicmVwb3J0Iiwic2Vzc2lvbiI6IjQyMTk2YjFjLTYxMjYtNDkwOS04NGJjLTU5NWI5M2U2ZTNlOCIsInRhc2siOiJUNSIsInN0YXRlIjoiVGVybWluYWRhIiwibWVzc2FnZSI6IkxvcyBzZWlzIGNyaXRlcmlvcyBzZSBjdW1wbGVuOyB2ZXJpZmljw7MgbGEgbWlzbWEgc2VzacOzbiBxdWUgaW1wbGVtZW50w7MiLCJ2ZXJpZmljYXRpb24iOiJEZWNrIGRlIDE3IGRpYXBvc2l0aXZhcyB5IGNvbnRlbnQtc2FtcGxlLnBwdHggZXhwb3J0YWRvcyBjb24gUG93ZXJQb2ludDsgc3VpdGUgY29tcGxldGEgZW4gdmVyZGUiLCJhdCI6IjIwMjYtMTItMjlUMTg6Mjg6MzUuMjQ1WiIsImFjdG9yIjpudWxsfQ== -->
- 2026-12-29T18:44:57.640Z — verify: Pruebas en verde: python -m pytest -q → 0 · HEAD fac12e8
<!-- team:tests {"verb":"verify","at":"2026-12-29T18:44:57.640Z","code":{"head":"fac12e86a32117ff2d2dbca7315e36ecdef0e5b4","dirty":[{"path":"README.md","sha256":"c69e418c110e848e881368d66d4718ef83f7e70e664b3df818de0238a5466453"},{"path":"pyproject.toml","sha256":"412c3915f51849bf91b891e28313fcb1e3d0d0e954f3c20bffa17e8fcf148dc5"},{"path":"src/pptx2web/__init__.py","sha256":"91ea95e94733036a318fd5dae34afeba7695ee6999bdad5b1bd3359a4e274888"},{"path":"src/pptx2web/metadata.py","sha256":"7cc7ce0415cf5dcd653665f4fe40ddc95cbf23cbaf4913ee0ec3b4c81fe14ddd"},{"path":"src/pptx2web/pipeline.py","sha256":"72690cccbdd3dabbb0b9fdfcbea103da1f8f7b07c9b0eab6a51b76fe866c7a19"},{"path":"tests/test_diagnostics.py","sha256":"ed32502b5a13ae347d4f9c0a56756b78f7ba46c79e047604242f27e91ffcc890"},{"path":"tests/test_gui_separation.py","sha256":"57a379045f42461a914f6212f090dbb024b6c09bf9ff0844d82f3511d1b55786"},{"path":".claude/hooks/team-beat.mjs","sha256":"d14abbb661e020377cbfe9216af5469149edae1d6ec8cbf036f34beb77bea0c0"},{"path":".claude/hooks/team-guard.mjs","sha256":"6ca7d1eca8780388dc9f9bff5bb71ecd0156014d57b4f157145144a79cef83fc"},{"path":".claude/settings.json","sha256":"3b74dbce9ddf61444f4b1bd9958227ef2fcc7f5904117e85059e6b962b0b85d3"},{"path":".claude/team.json","sha256":"85441c20db7f5f769b03afd17798f23d196f340ad6ec21484a661ab2b272dc41"},{"path":".claude/team.mjs","sha256":"38e4337f960036df3172af4af247ee17420f32d5abbd24abe7dc885623031804"},{"path":"AGENTS.md","sha256":"bd959e46b07ce35414b926dc57e55c1f9b751a4a49936509470bdec964a37b17"},{"path":"CLAUDE.md","sha256":"bd959e46b07ce35414b926dc57e55c1f9b751a4a49936509470bdec964a37b17"},{"path":"GEMINI.md","sha256":"bd959e46b07ce35414b926dc57e55c1f9b751a4a49936509470bdec964a37b17"},{"path":"docs/TEAM_MODELS.md","sha256":"4eaba662bdc9fd807a338eafb3aee74d8ad7723d9a11ecd0e70139731e6ec09c"},{"path":"src/pptx2web/content.py","sha256":"315b74e22a05038e0d0866034526856d05c7984cab5247db085923f99f030a07"},{"path":"tests/fixtures/content-sample.pptx","sha256":"48b82160fb4da186e4d469b34706fb9827e179fe73a9edac0c20a4d3e446fd23"},{"path":"tests/test-content.py","sha256":"b195d836257ddba5d7094af7cbc140277b8c409fcb73d41c42ec8dcedce16e3f"}]},"command":"python -m pytest -q","exit":0,"counts":null,"ms":7811} -->

## 9. Preguntas abiertas, decisiones e historial
- 2026-12-29 — Creado en to-do/ (Borrador, nivel M)
- 2026-12-29T18:23Z — Aprobado por Alex (Compuerta 2) · versión 83c05fc33270
- 2026-12-29T18:23Z — Movido a in-progress/ (En desarrollo)
- 2026-12-29 — Ajuste de prueba: `tests/test_gui_separation.py` admite `content.md` en la raíz del export; era una lista cerrada.
- 2026-12-29 — No se incluye como texto alternativo un nombre de archivo de imagen (ej. `logo.png`).
- LECCIÓN: ninguna
- 2026-12-29T18:28Z — Implementación terminada → En verificación · Pruebas en verde: python -m pytest -q → 0
- 2026-12-29T18:44Z — Reabierto: Subir la versión a 2026.12.29 para el release
- 2026-12-29 — DESVIACIÓN (alcance): src/pptx2web/__init__.py — Versión del release; cambio aceptado por el usuario. Se editó antes de registrar esta ampliación
- 2026-12-29T18:45Z — Implementación terminada → En verificación · Pruebas en verde: python -m pytest -q → 0
- 2026-12-29T18:45Z — Cerrado por Alex (Compuerta 3) ·pruebas vigentes de verify (2026-12-29 18:44) → done/
