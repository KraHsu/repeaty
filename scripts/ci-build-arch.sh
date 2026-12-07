#!/usr/bin/env bash
set -euo pipefail

# Inside container runtimes without Landlock support, pacman's download sandbox fails.
sed -i 's/^#DisableSandbox/DisableSandbox/' /etc/pacman.conf
grep -q '^DisableSandbox' /etc/pacman.conf || sed -i '/^\[options\]/a DisableSandbox' /etc/pacman.conf

pacman -Syu --noconfirm --needed \
  dbus \
  gtk3 \
  hicolor-icon-theme \
  libayatana-appindicator \
  librsvg \
  namcap \
  nodejs \
  openssl \
  pkgconf \
  rustup \
  webkit2gtk-4.1

host_uid="$(stat -c %u /work)"
if [ "$host_uid" -eq 0 ]; then
  useradd -m builder
  build_user=builder
  chown -R builder:builder /work/src-tauri /work/crates
elif id -nu "$host_uid" >/dev/null 2>&1; then
  build_user="$(id -nu "$host_uid")"
else
  useradd -m -u "$host_uid" builder
  build_user=builder
fi

su - "$build_user" -s /bin/bash <<'EOF'
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
rustup toolchain install 1.97.1 --profile minimal
rustup default 1.97.1
cd /work
./node_modules/.bin/tauri build --ci --no-bundle --config '{"build":{"beforeBuildCommand":""}}' -- --locked
node scripts/test-mcp-stdio.mjs
node scripts/build-arch-package.mjs
EOF

shopt -s nullglob
pkgs=(/work/src-tauri/target/release/bundle/arch/Repeaty_*_x86_64.pkg.tar.zst)
if [ "${#pkgs[@]}" -ne 1 ]; then
  printf 'Expected exactly one Arch package, found %d\n' "${#pkgs[@]}" >&2
  exit 1
fi
pkg_file="${pkgs[0]}"

pacman -Qpi "$pkg_file"
pacman -Qpl "$pkg_file"
pacman -U --noconfirm "$pkg_file"

test -x /usr/bin/repeaty-desktop
test -f /usr/share/applications/repeaty.desktop
test -f /usr/share/icons/hicolor/32x32/apps/repeaty-desktop.png
test -f /usr/share/icons/hicolor/128x128/apps/repeaty-desktop.png
test -f /usr/share/icons/hicolor/256x256/apps/repeaty-desktop.png
test -f /usr/share/icons/hicolor/512x512/apps/repeaty-desktop.png
test -f /usr/share/licenses/repeaty/LICENSE
test -f /usr/share/licenses/repeaty/NOTICE

su - "$build_user" -s /bin/bash <<'EOF'
set -euo pipefail
cd /work
REPEATY_DESKTOP_BINARY=/usr/bin/repeaty-desktop node scripts/test-mcp-stdio.mjs
EOF

namcap /work/packaging/arch/PKGBUILD
namcap "$pkg_file" || true

if [ "$host_uid" -eq 0 ]; then
  chown -R 0:0 /work/src-tauri /work/crates
fi
