#!/bin/bash
# Enables the repository's git hooks (.githooks/) for this clone.
set -e
cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath .githooks
echo "install-hooks: core.hooksPath = .githooks (pre-commit leak check enabled)"
