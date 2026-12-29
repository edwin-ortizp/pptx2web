# Modelos del equipo
_Última revisión: 2026-12-29_

Perfiles que usan el triage y las tareas ("Modelo sugerido: perfil"). Edítalos desde el panel (`team ui` › Modelos), que solo ofrece lo disponible, o editando solo esta tabla.

| Perfil | Para qué | Proveedor / modelo | Esfuerzo | Modo |
|---|---|---|---|---|
| rapido | XS, textos, ajustes de UI, tareas mecánicas | | | |
| local | cambios acotados de código sin datos sensibles; trabajo offline | | | |
| estandar | S y M: implementación normal | | | |
| razonamiento | L, arquitectura, depuración difícil, crítica | | | |

## Reglas
- Por defecto: XS → rapido · S → estandar · M → estandar (diseño con razonamiento) · L → razonamiento.
- Código o datos sensibles → nunca a un proveedor no autorizado.
