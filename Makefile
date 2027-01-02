UUID := opencode-usage@dinimixis
EXT_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
MO := locale/en/LC_MESSAGES/$(UUID).mo

build-schemas:
	glib-compile-schemas --strict schemas

pot:
	xgettext --from-code=UTF-8 --language=JavaScript \
		-k_ -kngettext:1,2 -kpgettext:1c,2 \
		--package-name="OpenCode Usage" \
		-o po/opencode-usage.pot extension.js prefs.js

translations: $(MO)

$(MO): po/en.po
	mkdir -p $(dir $@)
	msgfmt -o $@ $<

test:
	gjs -m tests/test-widgets.js
	gjs -m tests/test-data.js

install: build-schemas translations
	mkdir -p $(EXT_DIR)
	cp -r metadata.json extension.js prefs.js data.js widgets.js stylesheet.css schemas icons locale $(EXT_DIR)/
	@echo "Instalado en $(EXT_DIR)"
	@echo "Activa con: gnome-extensions enable $(UUID)"
	@echo "En Wayland cierra sesión y vuelve a entrar para que la Shell cargue la extensión."

pack: build-schemas translations
	rm -f $(UUID).zip
	# Se empaqueta schemas/ completo (incluida la entrada del directorio y
	# gschemas.compiled): GNOME Shell lo necesita en la carpeta de la extensión
	# y no todos los instaladores lo compilan al descomprimir.
	zip -r $(UUID).zip \
		metadata.json extension.js prefs.js data.js widgets.js \
		stylesheet.css schemas icons locale README.md README.en.md LICENSE
	@echo "Empaquetado: $(UUID).zip"
	@echo "Instalar:    gnome-extensions install --force $(UUID).zip"

uninstall:
	rm -rf $(EXT_DIR)

.PHONY: build-schemas pot translations test install uninstall pack
