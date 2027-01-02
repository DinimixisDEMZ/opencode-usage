# OpenCode Usage (GNOME Shell)

Español | [English](README.en.md)

[![Integral][badge-integral]][food-badges]

**AIxHuman Mixed** · decisión: humana · implementación: asistida
Herramientas: DeepSeek 1214 Flash + Tencent Hy4.1 Flash ·
servido por un humano.

<!-- markdownlint-disable-next-line MD013 -->
[badge-integral]: https://raw.githubusercontent.com/DinimixisDEMZ/ai-food-badges/main/badges/integral.svg

Extensión de GNOME Shell que muestra la cuota restante de tu suscripción
OpenCode (plan **Go**) tal y como se ve en el dashboard de
[opencode.ai/workspace](https://opencode.ai/workspace) — Uso de 5 horas,
Semanal y Mensual, con el tiempo hasta el reinicio de cada cuota.

Se muestra integrada en el **menú de fecha/notificaciones** (el del reloj),
como una sección más: encabezado "Uso de OpenCode" con botones compactos de
consola web, refrescar y preferencias arriba a la derecha, y las tres cuotas
en una sola fila (**5 horas** a la izquierda, **Semanal** al centro, **Mensual**
a la
derecha), cada una con su barra de progreso (dibujada con Cairo), el
porcentaje usado, el color según umbral y el tiempo restante hasta el
reinicio.

Al pie, la **cuota mensual en dólares** del modelo de referencia (usado y
restante), coherente con las barras:

```text
Mes $21.90 / $30.00          queda $8.10
```

No añade ningún icono a la barra superior.

## Capturas

**Menú del reloj** — tres cuotas, cuenta atrás y restante en dólares:

![Menú del reloj](docs/screenshots/clock-menu.png)

**Estadísticas** — medidores de cuota y mapa de actividad:

![Estadísticas](docs/screenshots/statistics-meters.png)

**Resúmenes locales** — sesiones, prompts, pasos, tokens y caché:

![Resúmenes](docs/screenshots/statistics-summaries.png)

**General** — plan, modelo de referencia y carga de límites:

![General](docs/screenshots/general.png)

## Cómo funciona

La cuota y las estadísticas salen de las **interfaces oficiales de opencode
v2**; la extensión no lee archivos internos ni duplica su lógica de
autenticación. Los límites y metadatos de modelos se obtienen de fuentes
públicas (detalladas más abajo):

| Dato | Interfaz |
| --- | --- |
| Credenciales | `opencode auth export` (token OAuth de Console y/o API key) |
| Estadísticas locales | `opencode stats --json` |
| Rangos exactos | `opencode api experimental.session.stats` |
| Límites y ofertas | consola pública de Go |
| Metadatos de modelos | models.dev y tabla de privacidad de la doc |

- La **cuota** se consulta con `GET https://opencode.ai/zen/go/v1/usage`
  usando el token OAuth de Console que ya usa el CLI (con la API key de Go
  como respaldo). **No copia ni guarda** el token en dconf.
- Header `User-Agent` fijo (`opencode-usage/1.0`), que identifica a la
  extensión, y `x-opencode-client: cli`. Cloudflare rechaza User-Agents
  genéricos de librerías con el error 1010.
- Si el servidor responde con error, se muestra su mensaje real (p. ej.
  `api_key_expired: …`) en lugar de un texto genérico.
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
El zip de la Release también puede descomprimerse directamente ahí: incluye
`schemas/gschemas.compiled`, necesario para que GNOME Shell lea los ajustes.

En Wayland cierra sesión y vuelve a entrar; en X11 puedes reiniciar la Shell
con `Alt+F2` → `r`. Después:

```sh
gnome-extensions enable opencode-usage@dinimixis
```

## Requisitos

- GNOME Shell 45 a 51
- **opencode v2** instalado y autenticado (`opencode auth login`), con acceso
  a OpenCode Go

## Estadísticas

La ventana de Preferencias incluye una página **Estadísticas** que consulta
`opencode stats --json` (y `opencode api` para el rango del mes):

- **Resúmenes** por periodo: Hoy, 7 días y Este mes (sesiones, prompts,
  pasos, tokens y caché; el coste solo se muestra si el CLI lo atribuye).
- **Por modelo**: coste, pasos y tokens de los 10 modelos más costosos (con su
  `providerID`).
- **Actividad**: heatmap de **pasos por día** (año, mes y semana) con rachas.

Notas: `opencode stats` tarda unos segundos (arranca o contacta el servidor en
segundo plano) y los resultados se memorizan un minuto. El CLI no expone
desglose por proyecto ni tokens/coste por día, así que esas vistas ya no
existen.

## Ofertas y recomendación

La página **Ofertas** de Preferencias lista los modelos de Go ordenados por
consumo, usando las **peticiones estimadas por 5 h** de la consola pública
(más peticiones = menos gasto por petición) y el **límite mensual** de cada
modelo. El orden ya implica la recomendación (la primera fila es la mejor
según consumo) y cada modelo puede fijarse como *modelo de referencia* con
**Usar**.

Cada fila muestra además:

- **Licencia**: candado abierto (open weights), cerrado (propietario) o con
  signo de exclamación (licencia especial, p. ej. Contributor).
- **Datos**: ojo cerrado (no recopila), abierto (recopila para entrenar) o
  neutro (según configuración o retención); el tooltip indica los días.
- **Contexto** y retención en el subtítulo.

Los iconos van a la izquierda del título y usan la paleta de Adwaita: verde
(open weights / sin entrenar), amarillo (retención o licencia especial) y rojo
(cerrado o entrena).

Los metadatos salen de [models.dev](https://models.dev) (`open_weights`,
contexto) y de la tabla de privacidad de la documentación (retención).

Los límites por modelo y las peticiones estimadas **no están expuestos ni por
la API ni por el CLI**: se obtienen parseando el HTML público de
[opencode.ai/console/go](https://opencode.ai/console/go) (sin autenticación y
solo al pulsar **Actualizar**), con la documentación de Go como respaldo. Es
la parte más frágil: si cambia el formato de la página, el botón muestra el
error y se conserva la caché local.

## Cuota y restante

Bajo cada medidor se muestra el consumo y, además, **cuánto queda** en % y en
dólares. La API solo devuelve el porcentaje usado, así que el importe en $ se
calcula a partir del **límite mensual del modelo de referencia**.

Los límites son **por modelo** y la fuente que los publica es la
[consola pública de Go](https://opencode.ai/console/go). La extensión la
descarga (botones **Actualizar** en *General → Cuota* y en *Ofertas*) y cachea
el resultado en `~/.cache/opencode-usage/go-models.json`. El selector
**Plan de OpenCode Go** (*General → Cuota*) elige la columna de la consola:
`Go`, `Go Plus` o `Go Teams` (este último toma los límites de Go + $5 por
modelo, según la documentación); al cambiarlo se recargan los límites. El
*modelo de referencia* puede elegirse a mano, desde la página **Ofertas**, o
dejarse en **Automático** (el modelo Go más usado este mes según `opencode
stats`, con caché de una hora).

Fracciones de la cuota mensual (según la documentación):

| Ventana | Fracción |
| --- | --- |
| 5 horas | 20% |
| Semanal | 50% |
| Mensual | 100% |

`restante$ = límite_mensual(modelo) × fracción × (1 − %usado / 100)`

Si no hay modelos cargados, se usa la **cuota mensual de respaldo**
configurable en *General*.

Nota: el % de la API es global (no por modelo), así que el restante es una
referencia frente al modelo elegido.

## Notas

- La extensión es exclusiva de la familia **OpenCode Go** (Go, Go Plus y Go
  Teams); solo esta familia expone el endpoint de cuota.
- El porcentaje que devuelve la API está redondeado (p. ej. `2` frente al
  `1.1%` que muestra la web); es el dato oficial de la API.
- Colores por umbral de uso: verde (<50 %), amarillo (50–79 %) y rojo
  (≥80 %); el `status` que devuelve la API (`warning`/`exceeded`) tiene
  prioridad.

## Licencia

GPL-3.0-or-later; el texto completo está en `LICENSE`. Los iconos de `icons/`
son del GNOME Icon Development Kit (CC0 1.0), atribuidos arriba.

## Estructura

```text
opencode-usage/
├── metadata.json
├── extension.js      # sección en el menú del reloj (GNOME Shell)
├── prefs.js          # ventana de Preferencias (UI)
├── data.js           # acceso a datos (CLI v2, API de cuota, docs, caché)
├── widgets.js        # helpers y widgets Cairo (medidor, heatmap, barras)
├── stylesheet.css
├── Makefile
├── icons/            # iconos simbólicos (GNOME Icon Development Kit, CC0)
├── docs/screenshots/ # capturas usadas en este README (no van en el zip)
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
| --- | --- | --- |
| Pestaña General | `ocu-settings-symbolic` | IDK (`cogged-wheel`) |
| Pestaña Estadísticas | `ocu-graph-symbolic` | IDK (`graph`) |
| Pestaña Ofertas | `starred-symbolic` | Tema (Adwaita) |
| Resúmenes | `ocu-analysis-symbolic` | IDK (`analysis`) |
| Por modelo | `ocu-brain-symbolic` | IDK (`brain-augmented`) |
| Lic.: abierta | `ocu-padlock-open-symbolic` | IDK (`padlock-open`) |
| Lic.: especial | `ocu-padlock-exclamation-symbolic` | `padlock-exclamation` |
| Lic.: cerrada | `ocu-padlock-closed-symbolic` | IDK (`padlock-closed`) |
| Datos: no recopila | `ocu-eye-closed-symbolic` | IDK (`eye-closed`) |
| Datos: según config. | `ocu-eye-symbolic` | IDK (`eye`) |
| Datos: recopila | `ocu-eye-open-symbolic` | IDK (`eye-open`) |

Los iconos del
[GNOME Icon Development Kit](https://gitlab.gnome.org/Teams/Design/icon-development-kit)
(licencia **CC0 1.0**) se empaquetan en `icons/` con sufijo `-symbolic` para
que GTK los reconozca como simbólicos y los recoloree según el tema. Licencia
usa candados y privacidad usa ojos, con colores Adwaita (verde, amarillo, rojo)
y el detalle en el tooltip de cada fila.

En el panel del reloj (Shell) se usan iconos del tema del sistema, ya que
GNOME Shell no expone el tema de iconos a las extensiones para añadir rutas
de búsqueda.

[food-badges]: https://github.com/DinimixisDEMZ/ai-food-badges
