#!/bin/sh
set -eu

profile="${1:-release}"
case "$profile" in
  debug)
    cargo_flags=""
    ;;
  release)
    cargo_flags="--release"
    ;;
  *)
    echo "usage: $0 <debug|release>" >&2
    exit 2
    ;;
esac

host_target="$(rustc -vV | sed -n 's/^host: //p')"
if [ -z "$host_target" ]; then
  echo "could not detect the Rust host target" >&2
  exit 1
fi

app_version="$(sed -n '/^name = "app"$/,/^$/s/^version = "\([^"]*\)"$/\1/p' src-tauri/Cargo.toml)"
runtime_version="$(sed -n '/^name = "krypton-remote"$/,/^$/s/^version = "\([^"]*\)"$/\1/p' src-tauri/remote-runtime/Cargo.toml)"
if [ -z "$app_version" ] || [ "$app_version" != "$runtime_version" ]; then
  echo "app and krypton-remote versions must match" >&2
  exit 1
fi

# shellcheck disable=SC2086 # An empty flag is intentional for debug builds.
cargo build $cargo_flags --manifest-path src-tauri/Cargo.toml -p krypton-remote
# The local Harness CLI is staged beside the remote runtime so installed and
# development builds can pass an absolute path to Pi lanes.
# shellcheck disable=SC2086 # An empty flag is intentional for debug builds.
cargo build $cargo_flags --manifest-path src-tauri/Cargo.toml -p app --bin kryptonctl
# The Harness Web proxy (spec 410) rides along so Krypton always launches the
# build that matches it, in development and in the installed app.
# shellcheck disable=SC2086 # An empty flag is intentional for debug builds.
cargo build $cargo_flags --manifest-path src-tauri/Cargo.toml -p app --bin krypton-web

# Honour CARGO_TARGET_DIR and build.target-dir instead of assuming src-tauri/target.
target_dir="$(cargo metadata --format-version 1 --no-deps --manifest-path src-tauri/Cargo.toml | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p')"
if [ -z "$target_dir" ]; then
  echo "could not detect the Cargo target directory" >&2
  exit 1
fi
source_path="$target_dir/$profile/krypton-remote"
destination_dir="src-tauri/remote-binaries/$host_target"
mkdir -p "$destination_dir"
install -m 755 "$source_path" "$destination_dir/krypton-remote"
install -m 755 "$target_dir/$profile/kryptonctl" "$destination_dir/kryptonctl"
install -m 755 "$target_dir/$profile/krypton-web" "$destination_dir/krypton-web"
echo "Staged krypton-remote for $host_target"
