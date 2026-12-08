#!/usr/bin/env bash
set -euo pipefail
root="$(pwd)"
prefix="$root/.render-gateway"
mkdir -p "$prefix/packages" "$prefix/unpacked" "$prefix/apt-lists/partial" "$prefix/apt-cache/archives/partial"
cd "$prefix/packages"
# Use the OS vendor's configured repositories; apt validates signed package indexes.
apt_options=(-o Dir::Etc::Parts=- -o "Dir::State::lists=$prefix/apt-lists" -o "Dir::Cache=$prefix/apt-cache" -o "APT::Sandbox::User=$(id -un)")
apt-get "${apt_options[@]}" update
apt-get "${apt_options[@]}" download nginx
for package in nginx_*.deb; do dpkg-deb -x "$package" "$prefix/unpacked"; done
binary="$prefix/unpacked/usr/sbin/nginx"
"$binary" -v
if ldd "$binary" | grep -q 'not found'; then echo 'Gateway dependency missing' >&2; exit 1; fi
sha256sum nginx_*.deb > "$prefix/nginx-package-sha256.txt"
cd "$root"
rollback="$prefix/rollback"
# Render may restore cached build artifacts without their nested .git directory.
# This directory contains generated rollback build files only, never application data.
rm -rf "$rollback"
git clone --single-branch --branch rollback/r09-9-1-80b1b0bc-service-role --depth 1 https://github.com/alik7500-wq/tozon-backend.git "$rollback"
test "$(git -C "$rollback" rev-parse HEAD)" = '53bd062274e239f7a9495da41a79a4f54458c033'
(cd "$rollback" && npm ci --omit=dev)
echo 'Gateway and pinned rollback artifact ready'
