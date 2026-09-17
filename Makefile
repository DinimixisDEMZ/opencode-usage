UUID := opencode-usage@dinimixis
EXT_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

build-schemas:
	glib-compile-schemas --strict schemas

test:
	gjs -m tests/test-widgets.js
	gjs -m tests/test-data.js

install: build-schemas
	mkdir -p $(EXT_DIR)
	cp -r metadata.json extension.js prefs.js data.js widgets.js stylesheet.css schemas icons $(EXT_DIR)/
	@echo "Instalado en $(EXT_DIR)"
	@echo "Activa con: gnome-extensions enable $(UUID)"
	@echo "En Wayland cierra sesión y vuelve a entrar para que la Shell cargue la extensión."

uninstall:
	rm -rf $(EXT_DIR)

.PHONY: build-schemas install uninstall
