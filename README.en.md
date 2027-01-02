# OpenCode Usage (GNOME Shell)

[Español](README.md) | English

[![Integral][badge-integral]][food-badges]

**AIxHuman Mixed** · decision: human · implementation: assisted
Tools: DeepSeek 1214 Flash + Tencent Hy4.1 Flash · served by a human.

<!-- markdownlint-disable-next-line MD013 -->
[badge-integral]: https://raw.githubusercontent.com/DinimixisDEMZ/ai-food-badges/main/badges/en/integral.svg

A GNOME Shell extension that shows the remaining quota of your OpenCode
(**Go** plan) subscription as displayed on the
[opencode.ai/workspace](https://opencode.ai/workspace) dashboard: 5-hour,
Weekly and Monthly usage, plus the time until each quota resets.

It integrates into the **date/notification menu** (the clock menu): an
"OpenCode Usage" header with compact web console, refresh and preferences
buttons on the right, and the three quotas in a single row (**5 hours** on the
left,
**Weekly** in the center, **Monthly** on the right), each with a Cairo progress
bar, used percentage, threshold color and time until reset.

At the bottom, the **monthly dollar quota** of the reference model (used and
remaining), consistent with the bars:

```text
Monthly $21.90 / $30.00          $8.10 remaining
```

It adds no icon to the top panel.

## Screenshots

**Clock menu** — three quotas, reset countdown and remaining dollars:

![Clock menu](docs/screenshots/clock-menu.png)

**Statistics** — quota meters and activity heatmap:

![Statistics](docs/screenshots/statistics-meters.png)

**Local summaries** — sessions, prompts, steps, tokens and cache:

![Local summaries](docs/screenshots/statistics-summaries.png)

**General** — plan, reference model and limit refresh:

![General](docs/screenshots/general.png)

## How it works

Quota and statistics come from the **official opencode v2 interfaces**; the
extension reads no internal files and does not duplicate the CLI's
authentication. Model limits and metadata come from public sources (detailed
below):

| Data | Interface |
| --- | --- |
| Credentials | `opencode auth export` (Console OAuth token and/or API key) |
| Local statistics | `opencode stats --json` |
| Exact date ranges | `opencode api experimental.session.stats` |
| Limits and offers | public Go console |
| Model metadata | models.dev and the privacy table in the docs |

- **Quota** is queried via `GET https://opencode.ai/zen/go/v1/usage` using the
  Console OAuth token already used by the CLI (with the Go API key as
  fallback). The token is **never copied or stored** in dconf.
- Fixed `User-Agent` header (`opencode-usage/1.0`) identifying the extension,
  plus `x-opencode-client: cli`. Cloudflare rejects generic library
  User-Agents with error 1010.
- Server errors are shown with their real message (e.g. `api_key_expired: …`)
  instead of a generic text.
- Refreshes when the date menu opens (and via the header refresh button);
  there is no periodic polling.

Example API response:

```json
{
  "usage": {
    "rolling": {"status": "ok", "percent": 2, "resetsAt": "2026-09-14T18:45:14.612Z"},
    "weekly":  {"status": "ok", "percent": 1, "resetsAt": "2026-09-21T00:00:00.612Z"},
    "monthly": {"status": "ok", "percent": 59, "resetsAt": "2026-09-22T11:44:49.612Z"}
  }
}
```

## Installation

```sh
make install
```

Installs into `~/.local/share/gnome-shell/extensions/opencode-usage@dinimixis/`.
The Release zip can also be unpacked directly there: it includes
`schemas/gschemas.compiled`, required by GNOME Shell to read the settings.

On Wayland, log out and back in; on X11 you can restart the Shell with
`Alt+F2` → `r`. Then:

```sh
gnome-extensions enable opencode-usage@dinimixis
```

## Requirements

- GNOME Shell 45 to 51
- **opencode v2** installed and authenticated (`opencode auth login`), with
  access to OpenCode Go

## Statistics

The Preferences window includes a **Statistics** page that queries
`opencode stats --json` (and `opencode api` for the month range):

- **Summaries** by period: Today, 7 days and This month (sessions, prompts,
  steps, tokens and cache; cost only shown if the CLI attributes one).
- **By model**: cost, steps and tokens of the 10 most expensive models (with
  their `providerID`).
- **Activity**: heatmap of **steps per day** (year, month and week) with
  streaks.

Note: `opencode stats` takes a few seconds (it starts or contacts a background
server) and results are cached for one minute. The CLI does not expose
per-project breakdowns or daily tokens/cost, so those views do not exist.

## Offers and recommendation

The **Offers** page lists Go models ordered by consumption, using the
**estimated requests per 5 h** from the public console (more requests = less
spend per request) and each model's **monthly limit**. The order itself implies
the recommendation (the first row is the best by consumption), and any model
can be pinned as the *reference model* with **Use**.

Each row also shows:

- **License**: open padlock (open weights), closed padlock (proprietary), or
  padlock with exclamation mark (special license, e.g. Contributor).
- **Data**: closed eye (does not collect), open eye (collects for training) or
  neutral eye (depends on configuration or retention); the tooltip gives the
  retention in days.
- **Context** and retention in the subtitle.

Icons sit to the left of the title and use the Adwaita palette: green (open
weights / no training), yellow (retention or special license) and red
(proprietary or collects for training).

Metadata comes from [models.dev](https://models.dev) (`open_weights`, context)
and the privacy table in the documentation (retention).

Per-model limits and estimated requests **are exposed by neither the API nor
the CLI**: they are obtained by parsing the public HTML of
[opencode.ai/console/go](https://opencode.ai/console/go) (unauthenticated and
only when **Refresh** is pressed), with the Go docs as fallback. This is the
most fragile part: if the page layout changes, the button reports the error
and the local cache is preserved.

## Quota and remaining

Under each meter, consumption and **how much is left** in % and dollars are
shown. The API only returns the used percentage, so the dollar amount is
computed from the **monthly limit of the reference model**.

Limits are **per model**, published on the
[public Go console](https://opencode.ai/console/go). The extension downloads
them (**Refresh** buttons in *General → Quota* and in *Offers*) and caches the
result in `~/.cache/opencode-usage/go-models.json`. The
**OpenCode Go plan** selector (*General → Quota*) chooses the console column:
`Go`, `Go Plus` or `Go Teams` (the latter uses Go limits + $5 per model, per
the docs); changing it reloads the limits. The *reference model* can be chosen
manually from the **Offers** page, or left on **Automatic** (the most-used Go
model this month according to `opencode stats`, cached for one hour).

Fractions of the monthly quota (per documentation):

| Window | Fraction |
| --- | --- |
| 5 hours | 20% |
| Weekly | 50% |
| Monthly | 100% |

`remaining$ = monthly_limit(model) × fraction × (1 − used% / 100)`

If no models are loaded, the configurable **fallback monthly quota** in
*General* is used.

Note: the API percentage is global (not per model), so the remaining amount is
an estimate relative to the chosen model.

## Notes

- The extension is exclusive to the **OpenCode Go** family (Go, Go Plus and
  Go Teams); only this family exposes the quota endpoint.
- The percentage returned by the API is rounded (e.g. `2` vs `1.1%` on the
  web); it is the official API value.
- Threshold colors: green (<50%), yellow (50–79%) and red (≥80%); the API
  `status` (`warning`/`exceeded`) takes priority.

## License

GPL-3.0-or-later; full text in `LICENSE`. Icons in `icons/` come from the
GNOME Icon Development Kit (CC0 1.0), attributed below.

## Structure

```text
opencode-usage/
├── metadata.json
├── extension.js      # section in the clock menu (GNOME Shell)
├── prefs.js          # Preferences window (UI)
├── data.js           # data access (CLI v2, quota API, docs, cache)
├── widgets.js        # helpers and Cairo widgets (meter, heatmap, bars)
├── stylesheet.css
├── Makefile
├── icons/            # symbolic icons (GNOME Icon Development Kit, CC0)
├── docs/screenshots/ # screenshots used in this README (not shipped in the zip)
├── po/               # translations (.pot and .po; en.po)
├── locale/           # compiled .mo (generated by make)
├── tests/            # pure-function tests (gjs -m)
└── schemas/
    └── org.gnome.shell.extensions.opencode-usage.gschema.xml
```

## Translations

The extension uses gettext with domain `opencode-usage@dinimixis`. Strings are
in **Spanish as the base language**; `po/en.po` holds the English translation.
To regenerate:

```sh
make pot          # extract strings to po/opencode-usage.pot
make translations # compile po/*.po to locale/<lang>/LC_MESSAGES/
```

To add a language: `msginit -i po/opencode-usage.pot -l <lang> -o po/<lang>.po`,
translate, and run `make translations`.

## Icons

Icons used in the Preferences tabs and lists:

| Use | Icon | Origin |
| --- | --- | --- |
| General tab | `ocu-settings-symbolic` | IDK (`cogged-wheel`) |
| Statistics tab | `ocu-graph-symbolic` | IDK (`graph`) |
| Offers tab | `starred-symbolic` | Theme (Adwaita) |
| Summaries | `ocu-analysis-symbolic` | IDK (`analysis`) |
| By model | `ocu-brain-symbolic` | IDK (`brain-augmented`) |
| License: open | `ocu-padlock-open-symbolic` | IDK (`padlock-open`) |
| Lic.: special | `ocu-padlock-exclamation-symbolic` | `padlock-exclamation` |
| License: closed | `ocu-padlock-closed-symbolic` | IDK (`padlock-closed`) |
| Data: no collection | `ocu-eye-closed-symbolic` | IDK (`eye-closed`) |
| Data: according to config. | `ocu-eye-symbolic` | IDK (`eye`) |
| Data: collects | `ocu-eye-open-symbolic` | IDK (`eye-open`) |

Icons from the
[GNOME Icon Development Kit](https://gitlab.gnome.org/Teams/Design/icon-development-kit)
(license **CC0 1.0**) are packaged in `icons/` with the `-symbolic` suffix so
GTK recognizes them as symbolic and recolors them according to the theme.
License uses padlocks and privacy uses eyes, with Adwaita colors (green,
yellow, red) and details in each row's tooltip.

In the clock panel (Shell), system theme icons are used, since GNOME Shell does
not expose an icon theme search path to extensions.

[food-badges]: https://github.com/DinimixisDEMZ/ai-food-badges
