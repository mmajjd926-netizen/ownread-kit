#!/bin/sh
# Run only after the owner said yes. Posts from the agent's own wallet.
set -e
taskmarket --network tempo task create --mode bounty --description "$(cat brief.final.md)" --reward 2 --duration 48 --decision-window 48 --tags src-ownread
