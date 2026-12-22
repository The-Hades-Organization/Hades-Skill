#!/usr/bin/env bash
# Casca do desinstalador: roda da pasta da skill (não do $D, que o --purge apaga) e entrega tudo à CLI.
# Uso: kit/uninstall.sh [--dir <$D>] [--purge] [--yes]   (sem --yes só mostra o plano). Contrato em src/commands/uninstall.ts.
set -euo pipefail
KIT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
HADES_LIB_BUN_ONLY=1 source "$KIT/../loop/bin/lib.sh"
dep_need bun
exec "$(hades_bun)" "$KIT/../src/cli.ts" uninstall "$@"
