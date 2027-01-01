#!/bin/bash
if [[ -x /usr/bin/python3 && -r "$HOME/.dlo/run.py" && -r "$HOME/.dlo/shared.py" ]]; then
    export STEAM_COMPAT_APP_ID="${STEAM_COMPAT_APP_ID:-${SteamAppId:-}}"
    exec /usr/bin/python3 -EsSB "$HOME/.dlo/run.py" "$@"
fi
exec "$@"
