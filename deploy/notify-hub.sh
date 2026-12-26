#!/bin/bash
# DRAW_CHANGE_NOTIFY adapter for notify-hub. Arguments: project, summary, body, link.
link=(); [ -n "${4:-}" ] && link=(--link "Open=$4")
exec "${NOTIFY_HUB_BIN:-$HOME/.local/bin/notify-hub}" send --source draw-change --kind change.guide --project "$1" --summary "$2" --body "$3" "${link[@]}"
