HOST ?= 0.0.0.0
PORT ?= 4173
STATE_DIR := $(HOME)/.workbench
PID_FILE := $(STATE_DIR)/server.pid
LOG_FILE := $(STATE_DIR)/server.log
CONFIG_FILE := $(STATE_DIR)/config.toml
STATIC_DIR := $(CURDIR)/web/dist
RELEASE_BIN := $(CURDIR)/server/target/release/workbench-server
DEBUG_BIN := $(CURDIR)/server/target/debug/workbench-server
# HTTPS on the tailnet via `tailscale serve` (Android Chrome only installs PWAs over HTTPS).
# Set TS_HTTPS=0 to skip it.
TS_HTTPS ?= 1
TS_HTTPS_PORT ?= 443
# First python3 with tomllib (3.11+), for reading the auth token.
PYTHON ?= $(shell for p in python3.14 python3.13 python3.12 python3.11 python3; do if command -v $$p >/dev/null 2>&1 && $$p -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then echo $$p; break; fi; done)

.DEFAULT_GOAL := help
.PHONY: help setup sync-skills up down restart status logs url build rebuild dev test test-full https-up https-down android-build android-install android-release android-install-release android-keystore android-publish mac-app mac-install tui-build tui-install

help:
	@echo "Workbench Commands (make <target>)"
	@echo ""
	@echo "  setup     One-time setup: toolchains, deps, build, CLIs, API keys, then start (macOS/Linux/WSL)"
	@echo "  sync-skills  Copy ~/.claude skills + plugins from this machine to every hc machine (MACHINE=name, DRY_RUN=1)"
	@echo "  up        Start Workbench daemon in background (default HOST=$(HOST), PORT=$(PORT))"
	@echo "  down      Stop Workbench daemon"
	@echo "  restart   Stop and restart Workbench daemon"
	@echo "  status    Show running status, PID, and access URLs"
	@echo "  url       Print Local, Wi-Fi LAN, and Tailscale URLs (with auth token)"
	@echo "  https-up  Serve Workbench over HTTPS on the tailnet (tailscale serve :$(TS_HTTPS_PORT))"
	@echo "  https-down Remove Workbench's tailscale serve HTTPS mapping"
	@echo "  logs      Tail server logs ($(LOG_FILE))"
	@echo "  build     Build frontend (web/dist) and Rust release binary"
	@echo "  rebuild   Build, then restart the daemon on the new binary"
	@echo "  android-build   Build the Android companion APK (android/app/build/outputs/apk/debug/app-debug.apk)"
	@echo "  android-install Build and install the Android APK via adb"
	@echo "  android-release Build the minified release APK (android/app/build/outputs/apk/release/app-release.apk)"
	@echo "  android-install-release Build and install the release APK via adb"
	@echo "  android-keystore One-time: create the release signing keystore (~/.workbench/android/release.jks)"
	@echo "  android-publish  Build + verify release-signed APK and publish it for OTA (NOTES=\"...\" optional)"
	@echo "  mac-app         Build the Mac app (mac/build/Workbench.app)"
	@echo "  mac-install     Build the Mac app, install it to /Applications and open it"
	@echo "  tui-build       Build wb, the terminal UI (tui/target/release/wb)"
	@echo "  tui-install     Build wb and install it to ~/.local/bin/wb (use it over mosh: docs/tui.md)"
	@echo "  dev       Run live hot-reload dev servers (./scripts/dev.sh)"
	@echo "  test      Run Rust tests (server and tui), web build, Vitest, the Playwright smoke suite (dark, every tab, 3 widths) and the style lint"
	@echo "  test-full Same as test, with the full Playwright matrix (dark and light)"

setup:
	@bash "$(CURDIR)/scripts/setup.sh"

sync-skills:
	@MACHINE="$(MACHINE)" DRY_RUN="$(DRY_RUN)" bash "$(CURDIR)/scripts/sync-skills.sh"

up:
	@mkdir -p "$(STATE_DIR)"
	@if [ -f "$(PID_FILE)" ]; then \
		PID=$$(cat "$(PID_FILE)" 2>/dev/null || true); \
		if [ -n "$$PID" ] && kill -0 "$$PID" 2>/dev/null; then \
			echo "Workbench is already running (PID $$PID)."; \
			$(MAKE) --no-print-directory https-up; \
			$(MAKE) --no-print-directory url; \
			exit 0; \
		else \
			rm -f "$(PID_FILE)"; \
		fi; \
	fi
	@if [ ! -d "$(STATIC_DIR)" ]; then \
		echo "Building frontend bundle..."; \
		cd "$(CURDIR)/web" && npm run build; \
	fi
	@BIN=""; \
	if [ -x "$(RELEASE_BIN)" ]; then \
		BIN="$(RELEASE_BIN)"; \
	elif [ -x "$(DEBUG_BIN)" ]; then \
		BIN="$(DEBUG_BIN)"; \
	else \
		echo "Building Rust server (debug)..."; \
		cd "$(CURDIR)/server" && cargo build; \
		BIN="$(DEBUG_BIN)"; \
	fi; \
	echo "Starting Workbench ($$BIN) on $(HOST):$(PORT)..."; \
	nohup "$$BIN" --host "$(HOST)" --port "$(PORT)" --static-dir "$(STATIC_DIR)" >> "$(LOG_FILE)" 2>&1 < /dev/null & \
	NEW_PID=$$!; \
	echo "$$NEW_PID" > "$(PID_FILE)"; \
	READY=0; \
	for i in 1 2 3 4 5 6 7 8 9 10; do \
		if ! kill -0 "$$NEW_PID" 2>/dev/null; then \
			echo "Workbench exited unexpectedly. Recent logs:"; \
			tail -n 20 "$(LOG_FILE)" || true; \
			rm -f "$(PID_FILE)"; \
			exit 1; \
		fi; \
		if curl -sf -o /dev/null "http://127.0.0.1:$(PORT)/"; then \
			READY=1; \
			break; \
		fi; \
		sleep 0.5; \
	done; \
	if [ "$$READY" -ne 1 ]; then \
		echo "Timed out waiting for port $(PORT). Check $(LOG_FILE)"; \
		exit 1; \
	fi; \
	echo "Workbench started (PID $$NEW_PID). Logs: $(LOG_FILE)"; \
	$(MAKE) --no-print-directory https-up; \
	$(MAKE) --no-print-directory url

down:
	@STOPPED=0; \
	if [ -f "$(PID_FILE)" ]; then \
		PID=$$(cat "$(PID_FILE)" 2>/dev/null || true); \
		if [ -n "$$PID" ] && kill -0 "$$PID" 2>/dev/null; then \
			echo "Stopping Workbench (PID $$PID)..."; \
			kill "$$PID" 2>/dev/null || true; \
			for i in 1 2 3 4 5 6 7 8 9 10; do \
				if ! kill -0 "$$PID" 2>/dev/null; then break; fi; \
				sleep 0.5; \
			done; \
			if kill -0 "$$PID" 2>/dev/null; then \
				kill -9 "$$PID" 2>/dev/null || true; \
			fi; \
			STOPPED=1; \
		fi; \
		rm -f "$(PID_FILE)"; \
	fi; \
	STRAY=$$(lsof -tiTCP:$(PORT) -sTCP:LISTEN 2>/dev/null || true); \
	if [ -n "$$STRAY" ]; then \
		for sp in $$STRAY; do \
			CMD=$$(ps -p "$$sp" -o comm= 2>/dev/null || true); \
			if echo "$$CMD" | grep -q "workbench-serve"; then \
				echo "Stopping Workbench listener on port $(PORT) (PID $$sp)..."; \
				kill "$$sp" 2>/dev/null || true; \
				STOPPED=1; \
			fi; \
		done; \
	fi; \
	$(MAKE) --no-print-directory https-down; \
	if [ "$$STOPPED" -eq 1 ]; then \
		echo "Workbench stopped."; \
	else \
		echo "Workbench is not running."; \
	fi

restart:
	@$(MAKE) --no-print-directory down
	@$(MAKE) --no-print-directory up

https-up:
	@if [ "$(TS_HTTPS)" = "1" ] && command -v tailscale >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; then \
		if tailscale serve --bg --https=$(TS_HTTPS_PORT) http://127.0.0.1:$(PORT) >/dev/null 2>&1; then \
			echo "HTTPS: tailscale serve :$(TS_HTTPS_PORT) -> 127.0.0.1:$(PORT)"; \
		else \
			echo "Warning: tailscale serve failed; HTTPS (PWA install) unavailable."; \
		fi; \
	fi

# Only removes the mapping when it points at Workbench, so other serves are left alone.
https-down:
	@if command -v tailscale >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; then \
		if tailscale serve status --json 2>/dev/null | grep -q '"Proxy": "http://127.0.0.1:$(PORT)"'; then \
			tailscale serve --https=$(TS_HTTPS_PORT) off >/dev/null 2>&1 && echo "HTTPS: tailscale serve :$(TS_HTTPS_PORT) removed"; \
		fi; \
	fi

status:
	@if [ -f "$(PID_FILE)" ]; then \
		PID=$$(cat "$(PID_FILE)" 2>/dev/null || true); \
		if [ -n "$$PID" ] && kill -0 "$$PID" 2>/dev/null; then \
			echo "Workbench: RUNNING (PID $$PID, port $(PORT))"; \
			echo "Logs:      $(LOG_FILE)"; \
			$(MAKE) --no-print-directory url; \
			exit 0; \
		fi; \
	fi; \
	echo "Workbench: STOPPED"

url:
	@TOKEN=""; \
	if [ "$(HOST)" != "127.0.0.1" ] && [ "$(HOST)" != "localhost" ] && [ -f "$(CONFIG_FILE)" ]; then \
		TOKEN=$$($(or $(PYTHON),python3) -c 'import tomllib, sys; print(tomllib.load(open(sys.argv[1], "rb")).get("auth_token", ""))' "$(CONFIG_FILE)" 2>/dev/null || true); \
	fi; \
	Q=""; \
	if [ -n "$$TOKEN" ]; then Q="/?token=$$TOKEN"; fi; \
	LAN_IP=$$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $$1}' || true); \
	TS_IP=$$(tailscale ip -4 2>/dev/null || true); \
	echo "  Local:     http://127.0.0.1:$(PORT)$$Q"; \
	if [ -n "$$LAN_IP" ]; then echo "  Wi-Fi LAN: http://$$LAN_IP:$(PORT)$$Q"; fi; \
	if [ -n "$$TS_IP" ]; then echo "  Tailscale: http://$$TS_IP:$(PORT)$$Q"; fi; \
	TS_HOST=$$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null || true); \
	if [ -n "$$TS_HOST" ] && tailscale serve status --json 2>/dev/null | grep -q '"Proxy": "http://127.0.0.1:$(PORT)"'; then \
		P=""; if [ "$(TS_HTTPS_PORT)" != "443" ]; then P=":$(TS_HTTPS_PORT)"; fi; \
		echo "  HTTPS/PWA: https://$$TS_HOST$$P$$Q   <- install on Android from this URL"; \
	fi

logs:
	@touch "$(LOG_FILE)"
	@tail -n 60 -f "$(LOG_FILE)"

build:
	@cd "$(CURDIR)/web" && npm run build
	@cd "$(CURDIR)/server" && cargo build --release

rebuild:
	@$(MAKE) --no-print-directory build
	@$(MAKE) --no-print-directory restart

dev:
	@cd "$(CURDIR)" && ./scripts/dev.sh

# Playwright runs against web/dist (vite preview on :4174), so the build comes first.
test:
	@cd "$(CURDIR)/server" && cargo test
	@cd "$(CURDIR)/tui" && cargo test
	@cd "$(CURDIR)/web" && npm run build
	@cd "$(CURDIR)/web" && npm test
	@cd "$(CURDIR)/web" && npm run typecheck:e2e
	@cd "$(CURDIR)/web" && npm run test:e2e
	@node "$(CURDIR)/web/scripts/check-styles.mjs"

test-full:
	@cd "$(CURDIR)/server" && cargo test
	@cd "$(CURDIR)/tui" && cargo test
	@cd "$(CURDIR)/web" && npm run build
	@cd "$(CURDIR)/web" && npm test
	@cd "$(CURDIR)/web" && npm run typecheck:e2e
	@cd "$(CURDIR)/web" && npm run test:e2e:full
	@node "$(CURDIR)/web/scripts/check-styles.mjs"

# A stale JAVA_HOME (e.g. inherited by the Workbench daemon) is ignored unless it holds a java binary.
# Otherwise Android Studio's bundled JDK (macOS/Linux), else empty so gradlew uses java on PATH.
ANDROID_JAVA_HOME := $(shell if [ -x "$$JAVA_HOME/bin/java" ]; then echo "$$JAVA_HOME"; else for j in "/Applications/Android Studio.app/Contents/jbr/Contents/Home" /opt/android-studio/jbr "$$HOME/android-studio/jbr" /snap/android-studio/current/jbr; do if [ -x "$$j/bin/java" ]; then echo "$$j"; break; fi; done; fi)
DEFAULT_ANDROID_HOME := $(if $(filter Darwin,$(shell uname -s)),$(HOME)/Library/Android/sdk,$(HOME)/Android/Sdk)
# The same phone can show up twice over wireless adb; install to ANDROID_SERIAL or the first device.
ADB_SERIAL = $(or $(ANDROID_SERIAL),$(shell adb devices 2>/dev/null | awk 'NR>1 && $$2=="device" {print $$1; exit}'))

android-build:
	@JAVA_HOME="$(ANDROID_JAVA_HOME)" \
	ANDROID_HOME="$${ANDROID_HOME:-$(DEFAULT_ANDROID_HOME)}" \
	bash -c 'cd "$(CURDIR)/android" && ./gradlew assembleDebug'
	@echo "APK: $(CURDIR)/android/app/build/outputs/apk/debug/app-debug.apk"

android-install: android-build
	@adb $(if $(ADB_SERIAL),-s "$(ADB_SERIAL)") install -r "$(CURDIR)/android/app/build/outputs/apk/debug/app-debug.apk"

android-release:
	@JAVA_HOME="$(ANDROID_JAVA_HOME)" \
	ANDROID_HOME="$${ANDROID_HOME:-$(DEFAULT_ANDROID_HOME)}" \
	bash -c 'cd "$(CURDIR)/android" && ./gradlew assembleRelease'
	@echo "APK: $(CURDIR)/android/app/build/outputs/apk/release/app-release.apk"

android-install-release: android-release
	@# -i makes the app its own installer of record so later OTA updates can install silently (no confirm prompt).
	@adb $(if $(ADB_SERIAL),-s "$(ADB_SERIAL)") install -r -i com.workbench.mobile "$(CURDIR)/android/app/build/outputs/apk/release/app-release.apk"

android-keystore:
	@KS="$(HOME)/.workbench/android/release.jks"; \
	if [ -e "$$KS" ]; then echo "Refusing to overwrite existing keystore: $$KS"; exit 1; fi; \
	mkdir -p "$$(dirname "$$KS")"; \
	KT="keytool"; [ -x "$(ANDROID_JAVA_HOME)/bin/keytool" ] && KT="$(ANDROID_JAVA_HOME)/bin/keytool"; \
	echo "Creating release keystore at $$KS (you will be prompted for a password)"; \
	"$$KT" -genkeypair -v -keystore "$$KS" -alias workbench -keyalg RSA -keysize 4096 -validity 10000 || exit 1; \
	echo ""; \
	echo "Add these lines to $(CURDIR)/android/local.properties (gitignored):"; \
	echo "  workbench.release.storeFile=$$KS"; \
	echo "  workbench.release.storePassword=<the password you just entered>"; \
	echo "  workbench.release.keyAlias=workbench"; \
	echo "  workbench.release.keyPassword=<the key password (same as store password if you were not asked separately)>"; \
	echo ""; \
	echo "WARNING: back up $$KS and its passwords somewhere safe. If you lose them, installed apps"; \
	echo "can never be updated in place (a different key forces an uninstall)."

android-publish: android-release
	@JAVA_HOME="$(ANDROID_JAVA_HOME)" \
	ANDROID_HOME="$${ANDROID_HOME:-$(DEFAULT_ANDROID_HOME)}" \
	NOTES='$(subst ','\'',$(NOTES))' \
	bash "$(CURDIR)/scripts/android-publish.sh"

mac-app:
	@PORT="$(PORT)" bash "$(CURDIR)/scripts/mac-app.sh"

mac-install:
	@PORT="$(PORT)" bash "$(CURDIR)/scripts/mac-app.sh" --install

tui-build:
	@cd "$(CURDIR)/tui" && cargo build --release

# `install` replaces the file, so a wb that is running keeps its old copy.
tui-install: tui-build
	@mkdir -p "$(HOME)/.local/bin"
	@install -m 755 "$(CURDIR)/tui/target/release/wb" "$(HOME)/.local/bin/wb"
	@echo "Installed $(HOME)/.local/bin/wb"
