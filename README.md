# OpenCode Usage (GNOME Shell)

Extensión de GNOME Shell que muestra la cuota restante de tu suscripción
OpenCode (plan **Go**) tal y como se ve en el dashboard de
[opencode.ai/workspace](https://opencode.ai/workspace) — Uso de 5 horas,
Uso Semanal y Uso Mensual, con el tiempo hasta el reinicio de cada cuota.

Se muestra integrada en el **menú de fecha/notificaciones** (el del reloj),
como una sección más: encabezado "Uso de OpenCode" con botones compactos de
refrescar y preferencias arriba a la derecha, y barras de progreso por
métrica (dibujadas con Cairo) con color según el umbral de uso y el tiempo
restante hasta el reinicio.

Al pie, la **cuota mensual en dólares** del modelo de referencia (usado y
restante), coherente con las barras:

```
Mes $21.90 / $30.00          queda $8.10
```

No añade ningún icono a la barra superior.

## Cómo funciona

- Lee la API key de tu plan desde `~/.local/share/opencode/auth.json`
  (`opencode-go`). **No copia ni guarda** el token en dconf.
- Consulta `GET https://opencode.ai/zen/go/v1/usage` con los headers
  obligatorios (`User-Agent: opencode/x.y.z`, `x-opencode-client: cli`);
  Cloudflare rechaza User-Agents genéricos con el error 1010.
- El `User-Agent` se **detecta automáticamente** desde la versión de la última
  sesión en `opencode.db` (ajustable/desactivable en *Avanzado*, con un valor
  de respaldo).
- Refresca al abrir el menú de fecha (y con el icono de refrescar de la
  cabecera); no hay consultas periódicas.

Respuesta de la API (ejemplo):

```json
{
  "usage": {
    "rolling": {"status": "ok", "percent": 2, "resetsAt": "2026-09-14T18:45:14.612Z"},
    "weekly":  {"status": "ok", "percent": 1, "resetsAt": "2026-09-21T00:00:00.612Z"},
    "monthly": {"status": "ok", "percent": 59, "resetsAt": "2026-09-22T11:44:49.612Z"}
  }
}
```

## Instalación

```sh
make install
```

Instala en `~/.local/share/gnome-shell/extensions/opencode-usage@dinimixis/`.

En Wayland cierra sesión y vuelve a entrar; en X11 puedes reiniciar la Shell
con `Alt+F2` → `r`. Después:

```sh
gnome-extensions enable opencode-usage@dinimixis
```

## Requisitos

- GNOME Shell 45 a 50
- Suscripción activa a OpenCode Go y CLI autenticada (`opencode` con cuenta)
- `sqlite3` en el PATH (para las estadísticas locales)

## Estadísticas

La ventana de Preferencias incluye una página **Estadísticas** que lee
`~/.local/share/opencode/opencode.db` en modo solo lectura (vía `sqlite3`):

- **Resúmenes** por periodo: Hoy, 7 días, Este mes y Global (coste, sesiones,
  tokens).
- **Por modelo**: coste, sesiones y tokens de los 10 modelos más costosos.
- **Por proyecto**: coste y sesiones de los 10 proyectos más costosos.

## Cuota y restante

Bajo cada medidor se muestra el consumo y, además, **cuánto queda** en % y en
dólares. La API solo devuelve el porcentaje usado, así que el importe en $ se
calcula a partir del **límite mensual del modelo de referencia**.

Los límites son **por modelo** y la documentación oficial los publica. La
extensión los descarga (botón **Actualizar** en *General → Cuota*) desde el
`.mdx` de la
[documentación de OpenCode Go](https://opencode.ai/docs/es/go) y los cachea
en `~/.cache/opencode-usage/go-models.json`. El *modelo de referencia* puede
elegirse a mano o dejarse en **Automático** (el modelo Go más usado este mes
según la BD local).

Fracciones de la cuota mensual (según la documentación):

| Ventana | Fracción |
|---|---|
| 5 horas | 20% |
| Semanal | 50% |
| Mensual | 100% |

`restante$ = límite_mensual(modelo) × fracción × (1 − %usado / 100)`

Si no hay modelos cargados, se usa la **cuota mensual de respaldo**
configurable en *General*.

Nota: el % de la API es global (no por modelo), así que el restante es una
referencia frente al modelo elegido.

## Notas

- La extensión es exclusiva de **OpenCode Go** (el plan Zen no expone endpoint
  de cuota).
- El porcentaje que devuelve la API está redondeado (p. ej. `2` frente al
  `1.1%` que muestra la web); es el dato oficial de la API.
- Colores por umbral de uso: verde (<50 %), amarillo (50–79 %) y rojo
  (≥80 %); el `status` que devuelve la API (`warning`/`exceeded`) tiene
  prioridad.

## Estructura

```
opencode-usage/
├── metadata.json
├── extension.js      # sección en el menú del reloj (GNOME Shell)
├── prefs.js          # ventana de Preferencias (UI)
├── data.js           # acceso a datos (API, SQLite, docs, caché)
├── widgets.js        # helpers y widgets Cairo (medidor, heatmap, barras)
├── stylesheet.css
├── Makefile
├── icons/            # iconos simbólicos (GNOME Icon Development Kit, CC0)
├── po/               # traducciones (.pot y .po; en.po)
├── locale/           # .mo compilados (generado por make)
├── tests/            # pruebas de funciones puras (gjs -m)
└── schemas/
    └── org.gnome.shell.extensions.opencode-usage.gschema.xml
```

## Traducciones

La extensión usa gettext con dominio `opencode-usage@dinimixis`. Las cadenas
están en **español como idioma base**; `po/en.po` contiene la traducción al
inglés. Para regenerar:

```sh
make pot          # extrae las cadenas a po/opencode-usage.pot
make translations # compila po/*.po a locale/<lang>/LC_MESSAGES/
```

Para añadir un idioma: `msginit -i po/opencode-usage.pot -l <lang> -o po/<lang>.po`,
traducir y `make translations`.

## Iconos

Iconos de las pestañas y listas de Preferencias:

| Uso | Icono | Origen |
|---|---|---|
| Pestaña General | `ocu-settings-symbolic` | IDK (`cogged-wheel`) |
| Pestaña Estadísticas | `ocu-graph-symbolic` | IDK (`graph`) |
| Pestaña Avanzado | `ocu-sliders-symbolic` | IDK (`sliders`) |
| Por modelo | `ocu-brain-symbolic` | IDK (`brain-augmented`) |
| Resúmenes | `document-open-recent-symbolic` | Tema (Adwaita) |
| Por proyecto | `folder-symbolic` | Tema (Adwaita) |

Los iconos del
[GNOME Icon Development Kit](https://gitlab.gnome.org/Teams/Design/icon-development-kit)
(licencia **CC0 1.0**) se empaquetan en `icons/` con sufijo `-symbolic` para
que GTK los reconozca como simbólicos y los recoloree según el tema.

Nota: los iconos grappa del IK de **trazo simple** (p. ej. `clock`, `folder`)
se renderizan como siluetas sólidas con el GTK actual, por eso esos dos usos
se cubren con los iconos equivalentes del tema, que son las versiones
compiladas de los mismos diseños (el propio IK los mapea a
`document-open-recent-symbolic` y `folder-symbolic`).

En el panel del reloj (Shell) se usan iconos del tema del sistema, ya que
GNOME Shell no expone el tema de iconos a las extensiones para añadir rutas
de búsqueda.
