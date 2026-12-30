#!/bin/sh
# RealUptime Monitor agent: one-line installer for Linux and macOS (REA-181, REA-454, REA-601).
#
#   curl -fsSL https://realuptime.io/agent/install.sh | REALUPTIME_TOKEN=rua_... sh
#
# This file is versioned and checksummed. Before piping it into a shell,
# fetch it, check it against the published checksum, then run it:
#
#   curl -fsSLo agent-install.sh https://realuptime.io/agent/install.sh
#   curl -fsSL https://realuptime.io/agent/install.sh.sha256 | sha256sum -c
#   REALUPTIME_TOKEN=rua_... sh agent-install.sh
#
# INSTALLER_SCRIPT_VERSION below is bumped on every change to this file.
# apps/agent/install.test.ts pins that install.sh.sha256, checked in next to
# this file and its served copy, matches this file's actual SHA256 (via
# `sha256sum install.sh`), so a change here without regenerating that
# checksum fails the suite rather than shipping a script whose published
# hash no longer matches what `curl | sh` actually fetches.
#
# What it does, in order, and nothing else:
#   1. Picks a method by what can actually be done on this host. On macOS
#      that is a launchd daemon running the release tarball under the
#      Node.js 22+ already installed. On Linux it is Docker when the docker
#      CLI is usable AND the agent image pulls (the pull happens here, at the
#      pick, so a registry that denies it, a host architecture the image does
#      not carry, or no route to ghcr.io never sends the install down a path
#      that cannot finish), otherwise a systemd service running the release
#      tarball under Node.js 22+, or, with no Node.js 22+ on the machine, the
#      release's standalone executable for its architecture, which has
#      Node.js built in.
#   2. Systemd path: resolves the release tag from the PUBLIC mirror
#      repository's own releases via the GitHub API, filtered to `agent-*`
#      tags (REA-601 -- never the monorepo's own `/releases/latest`: that
#      repository is private, so an anonymous request gets a bare 404
#      instead of a redirect, and even a working redirect there could land
#      on a release for a different product). Downloads that release's
#      tarball, its SHA256SUMS and SHA256SUMS.sig from the release URL,
#      verifies the signature on SHA256SUMS against the release key pinned
#      below (with openssl, or cosign when openssl is absent), then the
#      checksum. A release without a signature, a signature that does not
#      verify, a machine with neither openssl nor cosign, or a checksum
#      mismatch all abort before anything is unpacked.
#      Docker path: when cosign is installed, verifies the image's cosign
#      signature against the same key and refuses an image that fails it;
#      without cosign there is no way to check an image signature, so it
#      says so and runs the image. A pull the registry
#      denies (no read access for this host, or a stale `docker login`) fails
#      with a message naming exactly that and how to fall back to
#      --method systemd, not a bare docker error (REA-601).
#   3. Installs under /opt/realuptime-agent, creates an unprivileged system
#      user, writes the token to /etc/realuptime-agent/env (root:root 0600),
#      installs and starts a hardened systemd unit.
#
# It never opens a port, never writes anywhere but the paths named here, and
# the token is passed to the agent as an environment variable from a root-only
# file, never on a command line where `ps` could read it.
#
# Re-running is safe: it upgrades in place and restarts the service. While it
# does, the previous agent is kept in /opt/realuptime-agent.previous (root only).
#
# Flags:
#   --token TOKEN        the rua_... agent token (required, or REALUPTIME_TOKEN)
#   --url URL            override the RealUptime origin (self-hosted/staging)
#   --method docker|systemd|launchd   force a method instead of auto-detecting
#                        (launchd is macOS only)
#   --cluster NAME       optional cluster label (REALUPTIME_CLUSTER)
#   --node NAME          optional node label (REALUPTIME_NODE), default hostname
#   --version VER        pin a release (default: latest, or REALUPTIME_AGENT_VERSION)
#   --build node|go      which build of the agent to install (default node, or
#                        REALUPTIME_AGENT_BUILD). go installs the release's
#                        static Go executable (apps/agent-go) with the systemd
#                        or launchd method: no Node.js and no Docker needed.
#   --print-version      resolve and print the release tag this run would
#                        install, then exit; no token needed, nothing installed
#   --uninstall          stop and remove the systemd or launchd install
#
# The source of truth for this file is apps/agent/install/install.sh in the
# repository; apps/web/public/agent/install.sh is a byte-identical copy served
# by the website, pinned by apps/agent/install.test.ts.
INSTALLER_SCRIPT_VERSION="10"

set -eu

# The public mirror of apps/agent (scripts/publish-agent-mirror.mjs) --
# releases live HERE, not on the private monorepo, and this is also where
# `--version latest` resolves its tag from (see resolve_agent_tag below).
MIRROR_REPO="realuptimehq/realuptime-agent"
RELEASE_BASE="${REALUPTIME_RELEASE_BASE:-https://github.com/${MIRROR_REPO}/releases/download}"
MIRROR_API_BASE="${REALUPTIME_AGENT_API_BASE:-https://api.github.com/repos/${MIRROR_REPO}}"
# The release signing key, pinned in this file so a compromised download
# host cannot swap it: the cosign key served at
# https://realuptime.io/.well-known/cosign.pub (install.test.ts pins the two
# equal). REALUPTIME_RELEASE_PUBKEY names another key file, for a mirror
# that signs its own builds.
RELEASE_PUBKEY_PEM="-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEyZyJRubqmzj2g+Wwh8YTcs6OdDAK
rqI0MPmZgwKVNltl/1zGxIcEXhOg30ut03v2jLQklMpUJbFk6BkA8RsYmg==
-----END PUBLIC KEY-----"
IMAGE="ghcr.io/realuptimehq/agent:latest"
OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
INSTALL_DIR="/opt/realuptime-agent"
ENV_DIR="/etc/realuptime-agent"
ENV_FILE="$ENV_DIR/env"
UNIT_FILE="/etc/systemd/system/realuptime-agent.service"
SERVICE_USER="realuptime-agent"
OLD_DIR="/opt/realuptime-agent.previous"
OLD_CONTAINER="realuptime-agent-previous"
# macOS: the same release under the paths macOS expects for a local daemon.
MAC_INSTALL_DIR="/usr/local/lib/realuptime-agent"
MAC_ENV_DIR="/usr/local/etc/realuptime-agent"
MAC_ENV_FILE="$MAC_ENV_DIR/env"
MAC_LABEL="io.realuptime.agent"
MAC_PLIST="/Library/LaunchDaemons/$MAC_LABEL.plist"
MAC_LOG="/var/log/realuptime-agent.log"

TOKEN="${REALUPTIME_TOKEN:-}"
URL="${REALUPTIME_URL:-}"
METHOD=""
CLUSTER="${REALUPTIME_CLUSTER:-}"
NODE_LABEL="${REALUPTIME_NODE:-}"
VERSION="${REALUPTIME_AGENT_VERSION:-latest}"
BUILD="${REALUPTIME_AGENT_BUILD:-node}"
UNINSTALL=0
PRINT_VERSION=0

say() { printf '%s\n' "$*"; }
die() { printf 'realuptime-agent install: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --token) TOKEN="$2"; shift 2 ;;
    --url) URL="$2"; shift 2 ;;
    --method) METHOD="$2"; shift 2 ;;
    --cluster) CLUSTER="$2"; shift 2 ;;
    --node) NODE_LABEL="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --build) BUILD="$2"; shift 2 ;;
    --print-version) PRINT_VERSION=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) sed -n '2,75p' "$0"; exit 0 ;;
    *) die "unknown flag: $1" ;;
  esac
done

as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else need sudo; sudo "$@"; fi
}

uninstall_launchd() {
  as_root launchctl bootout "system/$MAC_LABEL" 2>/dev/null || true
  as_root rm -f "$MAC_PLIST"
  as_root rm -rf "$MAC_INSTALL_DIR" "$MAC_ENV_DIR"
  say "removed the launchd install"
}

uninstall_systemd() {
  as_root systemctl disable --now realuptime-agent.service 2>/dev/null || true
  as_root rm -f "$UNIT_FILE"
  as_root systemctl daemon-reload
  as_root rm -rf "$INSTALL_DIR" "$ENV_DIR" "$OLD_DIR"
  say "removed the systemd install; the service user $SERVICE_USER was left in place"
}

# Resolves the release tag this run should install: `agent-$VERSION` when a
# version was pinned (--version, or REALUPTIME_AGENT_VERSION), or the most
# recent `agent-*` release on the PUBLIC mirror repository when VERSION is
# "latest" (the default). Prints the tag on stdout; callers that need it in a
# variable use `tag="$(resolve_agent_tag)" || exit 1` -- the explicit `|| exit
# 1` is not decoration: a `die` reached from inside a command substitution's
# subshell only ends that subshell, so without it a resolution failure would
# leave `tag` empty and let the script stumble into a download with an empty
# tag instead of stopping.
#
# REA-601: this used to hit https://github.com/realuptimehq/realuptime/
# releases/latest and read the tag off the redirect's Location header. That
# repository is the private monorepo: an anonymous request gets a bare 404,
# never a redirect, so the old code read the tag as the literal path segment
# "latest" and died on every single default install. Querying the public
# mirror's own release list through the GitHub REST API needs no redirect to
# (mis)parse, and it is the only registry an anonymous customer can reach at
# all -- the mirror's tarball downloads below already depend on that same
# fact. The result is filtered to `agent-*` tags explicitly, rather than
# trusting "most recent release" blindly: a misconfigured
# REALUPTIME_AGENT_API_BASE pointed at the wrong repository, or a mirror that
# ever carried more than one product's releases, then fails loudly instead of
# silently installing whatever that repo's newest tag happens to be.
resolve_agent_tag() {
  if [ "$VERSION" != "latest" ]; then
    printf '%s\n' "agent-$VERSION"
    return 0
  fi
  need curl
  body="$(curl -fsSL "$MIRROR_API_BASE/releases" 2>/dev/null)" \
    || die "could not reach $MIRROR_API_BASE/releases to resolve the latest agent release; pass --version or set REALUPTIME_AGENT_VERSION"
  tag="$(printf '%s' "$body" | grep -o '"tag_name": *"agent-[^"]*"' | head -n 1 | sed 's/^"tag_name": *"//; s/"$//')"
  case "$tag" in
    agent-*) printf '%s\n' "$tag"; return 0 ;;
    *) die "could not resolve the latest agent release tag from $MIRROR_API_BASE/releases (no agent-* release found there); pass --version or set REALUPTIME_AGENT_VERSION" ;;
  esac
}

if [ "$UNINSTALL" -eq 1 ]; then
  if [ "$OS_NAME" = "Darwin" ]; then uninstall_launchd; else uninstall_systemd; fi
  exit 0
fi

if [ "$PRINT_VERSION" -eq 1 ]; then
  resolve_agent_tag
  exit 0
fi

[ -n "$TOKEN" ] || die "no token. Pass --token rua_... (shown once when you register the agent in the dashboard)."
case "$TOKEN" in rua_*) ;; *) die "that does not look like an agent token (expected rua_...)";; esac
case "$BUILD" in node|go) ;; *) die "unknown --build $BUILD (node|go)" ;; esac
if [ "$BUILD" = go ] && [ "$METHOD" = docker ]; then
  die "--build go installs a native service; use --method systemd (Linux) or launchd (macOS)"
fi

# Node.js 22+ present: the binary install can run on this host.
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "${major:-0}" -ge 22 ] 2>/dev/null
}

# Pulls the agent image now, at the pick. A pull that works leaves the image
# local, so the later `docker run` has nothing left to fetch; one that fails
# records why (first line only) and answers no.
image_pullable() {
  pull_out="$(docker pull "$IMAGE" 2>&1)" && return 0
  pull_why="$(printf '%s' "$pull_out" | head -n 1)"
  return 1
}

METHOD_CHOSEN_BY_US=0
if [ -z "$METHOD" ]; then
  METHOD_CHOSEN_BY_US=1
  if [ "$OS_NAME" = "Darwin" ]; then
    METHOD=launchd
  elif [ "$BUILD" = go ]; then
    METHOD=systemd
  elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    if image_pullable; then
      METHOD=docker
    else
      METHOD=systemd
      say "could not pull $IMAGE (${pull_why:-no reason given}); installing the release binary instead"
    fi
  else
    METHOD=systemd
  fi
fi

env_lines() {
  printf 'REALUPTIME_TOKEN=%s\n' "$TOKEN"
  [ -n "$URL" ] && printf 'REALUPTIME_URL=%s\n' "$URL"
  [ -n "$CLUSTER" ] && printf 'REALUPTIME_CLUSTER=%s\n' "$CLUSTER"
  [ -n "$NODE_LABEL" ] && printf 'REALUPTIME_NODE=%s\n' "$NODE_LABEL"
  return 0
}

keep_settings() {
  kept="$(awk -F= 'NR == FNR { ours[$1] = 1; next }
    { name = $1; gsub(/[ \t]/, "", name) }
    name != "" && name != "REALUPTIME_TOKEN_FILE" && !(name in ours)' "$1" -)"
  [ -z "$kept" ] || printf '%s\n' "$kept" >> "$1"
}

# Writes the release key into directory $1 and prints its path.
release_pubkey() {
  if [ -n "${REALUPTIME_RELEASE_PUBKEY:-}" ]; then
    printf '%s\n' "$REALUPTIME_RELEASE_PUBKEY"
    return
  fi
  printf '%s\n' "$RELEASE_PUBKEY_PEM" > "$1/release.pub"
  printf '%s\n' "$1/release.pub"
}

verify_image() {
  # $1 = image reference. An image whose signature cosign cannot verify is
  # refused. Without cosign, or with a cosign too old to read the signature
  # format, nothing here can check it, so those cases say so and go on.
  if command -v cosign >/dev/null 2>&1; then
    keydir="$(mktemp -d)"
    key="$(release_pubkey "$keydir")"
    if cosign verify --key "$key" "$1" >/dev/null 2>&1; then
      rm -rf "$keydir"
      say "verified image signature with cosign ($1)"
    elif cosign version 2>&1 | grep -Eq 'GitVersion:[[:space:]]+v[0-2][.]'; then
      # Images are signed as sigstore bundles, which cosign reads from 3.0.
      rm -rf "$keydir"
      say "this cosign is older than 3.0 and cannot read the signature on $1: running it unverified (cosign 3 or newer verifies it)"
    else
      rm -rf "$keydir"
      die "cosign could not verify the signature on $1: refusing to run it. Install with --method systemd to use the signed release instead."
    fi
  else
    say "cosign not found: skipping image signature verification (install cosign to verify $1 before it runs)"
  fi
}

# systemd runs this machine. The systemctl command alone is not enough: a
# container often has it with no systemd behind it.
systemd_ok() {
  command -v systemctl >/dev/null 2>&1 && systemctl show --property=Version >/dev/null 2>&1
}

# Watches the new container for five seconds. Docker restarts a program that
# cannot run, so a restart is a failure as much as a stop. Leaves the last
# line the container wrote in container_why.
container_stays_up() {
  healthy="${1:-true 0}"
  for _ in 1 2 3 4 5; do
    sleep 1
    [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' realuptime-agent 2>/dev/null)" = "$healthy" ] && continue
    container_why="$(docker logs --tail 1 realuptime-agent 2>&1 | head -n 1)"
    return 1
  done
}

old_container_is_back() {
  if docker inspect "$OLD_CONTAINER" >/dev/null 2>&1; then
    docker rm -f realuptime-agent >/dev/null 2>&1
    docker rename "$OLD_CONTAINER" realuptime-agent >/dev/null 2>&1
  fi
  docker start "$old_id" >/dev/null 2>&1 \
    && [ "$(docker inspect -f '{{.Id}}' realuptime-agent 2>/dev/null)" = "$old_id" ] \
    && container_stays_up "true $(docker inspect -f '{{.RestartCount}}' realuptime-agent 2>/dev/null)"
}

restore_container() {
  trap '' HUP INT TERM
  set +e
  for _ in 1 2 3 4 5; do
    if old_container_is_back; then
      say "the previous agent is running again" >&2
      return
    fi
    sleep 1
  done
  say "the previous agent could not be started again: NO AGENT IS RUNNING on this machine" >&2
}

install_docker() {
  say "installing with Docker ($IMAGE)"
  local_copy=0
  if [ "$METHOD_CHOSEN_BY_US" = 0 ] && ! image_pullable; then
    say "could not pull $IMAGE (${pull_why:-no reason given})"
    if docker image inspect "$IMAGE" >/dev/null 2>&1; then local_copy=1; fi
  fi
  verify_image "$IMAGE"
  [ "$local_copy" = 0 ] || say "using the copy of $IMAGE on this machine, which may be older"
  if docker inspect "$OLD_CONTAINER" >/dev/null 2>&1; then
    if [ "$(docker inspect -f '{{.State.Running}} {{.State.Restarting}}' realuptime-agent 2>/dev/null)" = "true false" ] \
      && container_stays_up "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' realuptime-agent)"; then
      docker rm -f "$OLD_CONTAINER" >/dev/null
    else
      say "an earlier install was cut off; starting the agent it had set aside"
      docker rm -f realuptime-agent >/dev/null 2>&1 || true
      docker rename "$OLD_CONTAINER" realuptime-agent
      docker start realuptime-agent >/dev/null 2>&1 || true
    fi
  fi
  # The token travels in an env file handed to docker, never in argv.
  tmp="$(mktemp)"
  env_lines > "$tmp"
  set --
  if old_image="$(docker inspect -f '{{.Image}}' realuptime-agent 2>/dev/null)"; then
    image_env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$old_image" 2>/dev/null || true)"
    old_binds="$(docker inspect -f '{{range .HostConfig.Binds}}{{println .}}{{end}}' realuptime-agent)"
    docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' realuptime-agent | grep -vxF -e "$image_env" | keep_settings "$tmp"
    while IFS= read -r bind; do
      case "$bind" in ''|*:/host|*:/host:*) ;; *) set -- "$@" -v "$bind" ;; esac
    done <<BINDS
$old_binds
BINDS
    old_limits="$(docker inspect -f '{{with .HostConfig}}{{.Memory}} {{.MemorySwap}} {{.MemoryReservation}} {{.NanoCpus}} {{.CpuShares}} {{.PidsLimit}}{{end}}' realuptime-agent 2>/dev/null || true)"
    for limit in $(printf '%s\n' "$old_limits" | LC_ALL=C awk '
      BEGIN { split("memory memory-swap memory-reservation cpus cpu-shares pids-limit", flag, " ") }
      { for (i = 1; i <= NF; i++) if ($i ~ /^-?[0-9]+$/ && $i != 0) print "--" flag[i] "=" (i == 4 ? sprintf("%.9f", $i / 1e9) : $i) }'); do
      set -- "$@" "$limit"
    done
  fi
  had_agent=0
  if [ "$(docker inspect -f '{{.State.Running}} {{.State.Restarting}}' realuptime-agent 2>/dev/null)" = "true false" ]; then
    had_agent=1
    old_id="$(docker inspect -f '{{.Id}}' realuptime-agent)"
    trap restore_container EXIT
    trap 'exit 1' HUP INT TERM
    docker stop realuptime-agent >/dev/null
    docker rename realuptime-agent "$OLD_CONTAINER"
  else
    docker rm -f realuptime-agent >/dev/null 2>&1 || true
  fi
  # `docker run` implicitly pulls when the image is not already local, so a
  # registry that denies the pull (no read access for this host, or a stale
  # `docker login`) surfaces here as a bare docker error unless it is
  # translated (REA-601): captured rather than streamed so the exact text
  # can be matched, never printed as noise on the success path.
  # --network host, REA-780. An agent watching its own host has to share that
  # host's network: on the default bridge, 127.0.0.1 inside the container is
  # the CONTAINER, so every check a customer points at a host-local service is
  # refused forever while the service is healthy. Measured on our own account,
  # one such check produced 2,819 failures against 22 successes in a day. This
  # installer's whole job is to put the agent where it can see the machine, so
  # the flag is part of the command and not a documented option.
  # --pid host and the read-only / at /host, for the same reason: without
  # them the container reads its own cgroup and overlay filesystem, reports
  # vantage "container", and the server refuses those metrics for an agent
  # already pinned to "host". With /host/proc/stat present the collector
  # reads the machine's /proc, /sys and filesystems (collect-linux.ts), the
  # same mount the Kubernetes DaemonSet uses.
  # --cap-drop ALL, no-new-privileges and a read-only root: the same
  # boundary the Kubernetes DaemonSet sets. The image already runs as the
  # unprivileged `node` user and writes nothing, so these cost the agent
  # nothing and leave a compromised process no capability to regain.
  if run_out="$(docker run -d --name realuptime-agent --restart unless-stopped --network host --pid host -v /:/host:ro --cap-drop ALL --security-opt no-new-privileges:true --read-only --env-file "$tmp" "$@" "$IMAGE" 2>&1)"; then
    rm -f "$tmp"
  else
    rm -f "$tmp"
    case "$run_out" in
      *unauthorized*|*denied*)
        # Docker was our pick, not the customer's, and the host can run the
        # agent without it: install that way instead of stopping (REA-841).
        # A customer who asked for --method docker still gets the error.
        if [ "$METHOD_CHOSEN_BY_US" = 1 ] && [ "$had_agent" = 0 ] && node_ok; then
          say "could not pull $IMAGE (the registry denied it); installing as a systemd service instead"
          install_systemd
          return
        fi
        die "could not pull $IMAGE: the registry denied the request. This means the registry is not letting this host read the image, or your \`docker login ghcr.io\` lost read access to it. Check access to ghcr.io/realuptimehq/agent, or install with --method systemd instead (needs Node.js 22+, no Docker). Raw error: $run_out" ;;
      *) die "docker run failed: $run_out" ;;
    esac
  fi
  if ! container_stays_up; then
    # Docker was our pick, and the signed release runs without it.
    if [ "$METHOD_CHOSEN_BY_US" = 1 ] && [ "$had_agent" = 0 ] && systemd_ok; then
      say "the container did not stay running (${container_why:-it wrote no message}); installing the release without Docker instead"
      docker rm -f realuptime-agent >/dev/null 2>&1 || true
      install_systemd
      return
    fi
    [ "$had_agent" = 0 ] || die "the new container did not stay running. Its last message: ${container_why:-none}"
    die "the container started but did not stay running. Its last message: ${container_why:-none}. See all of them with: docker logs realuptime-agent"
  fi
  if [ "$had_agent" = 1 ]; then
    trap - EXIT HUP INT TERM
    docker rm -f "$OLD_CONTAINER" >/dev/null 2>&1 || true
  fi
  running="$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' realuptime-agent 2>/dev/null || true)"
  say "done. Agent ${running:-of unknown version} is running as container 'realuptime-agent'; it appears in the dashboard within a minute."
}

# SHA256 of a file: sha256sum where it exists (Linux), shasum -a 256 otherwise
# (macOS ships only the latter).
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    need shasum
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# Checks SHA256SUMS against its signature: cosign's detached signature, an
# ECDSA P-256 signature over the file's SHA-256, base64 encoded, which
# openssl verifies as well as cosign does. Fails closed.
verify_signature() {
  # $1 = sums path, $2 = signature path, $3 = directory for scratch files
  [ -s "$2" ] || die "this release has no SHA256SUMS.sig: refusing to install an unsigned release"
  key="$(release_pubkey "$3")"
  if command -v openssl >/dev/null 2>&1; then
    openssl base64 -d -A -in "$2" -out "$3/SHA256SUMS.sig.der" 2>/dev/null \
      && openssl dgst -sha256 -verify "$key" -signature "$3/SHA256SUMS.sig.der" "$1" >/dev/null 2>&1 \
      || die "the signature on SHA256SUMS did not verify: refusing to install"
    say "verified release signature"
  elif command -v cosign >/dev/null 2>&1; then
    cosign verify-blob --key "$key" --signature "$2" --insecure-ignore-tlog=true "$1" >/dev/null 2>&1 \
      || die "the signature on SHA256SUMS did not verify: refusing to install"
    say "verified release signature with cosign"
  else
    die "neither openssl nor cosign is installed, so the release signature cannot be checked: install openssl and run this again"
  fi
}

verify_release() {
  # $1 = tarball path, $2 = sums path, $3 = signature path
  verify_signature "$2" "$3" "$(dirname "$2")"
  expected="$(grep " $(basename "$1")\$" "$2" | awk '{print $1}')"
  [ -n "$expected" ] || die "SHA256SUMS does not list $(basename "$1")"
  actual="$(sha256_of "$1")"
  [ "$expected" = "$actual" ] || die "checksum mismatch for $(basename "$1"): refusing to install"
  say "verified SHA256 checksum"
}

# The standalone executable's architecture suffix for this machine, or
# nothing when no build exists for it (build-binary.sh).
binary_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo x64 ;;
    aarch64|arm64) echo arm64 ;;
    *) echo "" ;;
  esac
}

service_stays_up() {
  for _ in 1 2 3 4 5; do
    sleep 1
    systemctl is-active --quiet realuptime-agent.service || return 1
  done
}

restore_systemd() {
  trap '' HUP INT TERM
  set +e
  if as_root test -f "$OLD_DIR/unit"; then
    as_root rm -rf "$INSTALL_DIR"
    as_root cp -a "$OLD_DIR/program" "$INSTALL_DIR"
    as_root cp -a "$OLD_DIR/env" "$ENV_FILE"
    as_root cp -a "$OLD_DIR/unit" "$UNIT_FILE"
    as_root systemctl daemon-reload
  fi
  if as_root systemctl restart realuptime-agent.service && service_stays_up; then
    as_root rm -rf "$OLD_DIR"
    say "the previous agent is running again" >&2
  else
    say "the previous agent could not be started again: NO AGENT IS RUNNING on this machine. Its files are in $OLD_DIR" >&2
  fi
}

install_systemd() {
  systemd_ok || die "this machine does not run systemd, so the agent cannot be installed as a service here. Start Docker on it, or install Docker, and run this again. To run the agent under another service manager, see https://docs.realuptime.io/monitor-agent#install"
  need curl; need tar

  tag="$(resolve_agent_tag)" || exit 1
  version="${tag#agent-}"
  work="$(mktemp -d)"
  curl -fsSL -o "$work/SHA256SUMS" "$RELEASE_BASE/$tag/SHA256SUMS"
  curl -fsSL -o "$work/SHA256SUMS.sig" "$RELEASE_BASE/$tag/SHA256SUMS.sig" || : > "$work/SHA256SUMS.sig"

  # Node.js 22+ on the machine runs the small tarball. Without it (most
  # database servers have neither Node.js nor Docker), the release's
  # standalone executable carries its own Node.js and needs nothing else.
  if [ "$BUILD" = go ]; then
    arch="$(binary_arch)"
    artifact="realuptime-agent-go-$version-linux-$arch"
    if [ -z "$arch" ] || ! grep -q " $artifact\$" "$work/SHA256SUMS"; then
      die "$tag has no Go build for linux $(uname -m); install without --build go"
    fi
  elif node_ok; then
    artifact="realuptime-agent-$version.tgz"
  else
    arch="$(binary_arch)"
    artifact="realuptime-agent-$version-linux-$arch"
    if [ -z "$arch" ] || ! grep -q " $artifact\$" "$work/SHA256SUMS"; then
      die "Node.js 22 or newer is not installed and $tag has no standalone build for $(uname -m). Install Node.js 22+ or Docker and run this again."
    fi
  fi
  say "downloading $tag ($artifact)"
  curl -fsSL -o "$work/$artifact" "$RELEASE_BASE/$tag/$artifact"
  verify_release "$work/$artifact" "$work/SHA256SUMS" "$work/SHA256SUMS.sig"

  if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    as_root useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER" 2>/dev/null \
      || as_root adduser --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
  fi
  have_old=0
  if as_root test -f "$OLD_DIR/started" && service_stays_up; then
    as_root rm -rf "$OLD_DIR"
  fi
  if as_root test -f "$OLD_DIR/unit"; then
    have_old=1
  elif [ -f "$UNIT_FILE" ] && systemctl is-active --quiet realuptime-agent.service; then
    as_root rm -rf "$OLD_DIR"
    as_root mkdir -m 0700 "$OLD_DIR"
    as_root cp -a "$INSTALL_DIR" "$OLD_DIR/program"
    as_root cp -a "$ENV_FILE" "$OLD_DIR/env"
    as_root cp -a "$UNIT_FILE" "$OLD_DIR/unit.part"
    as_root mv "$OLD_DIR/unit.part" "$OLD_DIR/unit"
    have_old=1
  fi
  if [ "$have_old" = 1 ]; then
    trap restore_systemd EXIT
    trap 'exit 1' HUP INT TERM
  fi
  as_root mkdir -p "$INSTALL_DIR" "$ENV_DIR"
  if [ "$BUILD" != go ] && node_ok; then
    as_root tar -xzf "$work/$artifact" -C "$INSTALL_DIR" --strip-components=1
    exec_start="$(command -v node) $INSTALL_DIR/dist/agent.js"
  else
    as_root mkdir -p "$INSTALL_DIR/bin"
    as_root install -m 0755 "$work/$artifact" "$INSTALL_DIR/bin/realuptime-agent"
    exec_start="$INSTALL_DIR/bin/realuptime-agent"
  fi
  as_root chown -R root:root "$INSTALL_DIR"

  tmp="$(mktemp)"
  env_lines > "$tmp"
  if as_root test -f "$ENV_FILE"; then
    as_root cat "$ENV_FILE" | keep_settings "$tmp"
  fi
  as_root install -m 0600 -o root -g root "$tmp" "$ENV_FILE"
  rm -f "$tmp"

  tmpunit="$(mktemp)"
  cat > "$tmpunit" <<UNIT
[Unit]
Description=RealUptime Monitor agent
Documentation=https://docs.realuptime.io/monitor-agent
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=$exec_start
EnvironmentFile=$ENV_FILE
User=$SERVICE_USER
Restart=always
RestartSec=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectKernelTunables=true
ProtectControlGroups=false
RestrictSUIDSGID=true
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
UNIT
  as_root install -m 0644 "$tmpunit" "$UNIT_FILE"
  rm -f "$tmpunit"
  rm -rf "$work"

  as_root systemctl daemon-reload
  as_root systemctl enable realuptime-agent.service
  as_root systemctl restart realuptime-agent.service
  [ "$have_old" = 0 ] || as_root touch "$OLD_DIR/started"
  if ! service_stays_up; then
    die "agent $version did not stay running. Its last message: $(as_root journalctl _SYSTEMD_UNIT=realuptime-agent.service -n 1 -o cat 2>/dev/null || true). See all of them with: journalctl -u realuptime-agent"
  fi
  trap - EXIT HUP INT TERM
  as_root rm -rf "$OLD_DIR"
  say "done. Agent $version is running (systemctl status realuptime-agent); it appears in the dashboard within a minute."
}

# Single-quotes a value for a file the daemon's shell sources.
sh_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

install_launchd() {
  [ "$OS_NAME" = "Darwin" ] || die "--method launchd is for macOS; on this host use docker or systemd"
  need curl; need tar; need launchctl
  [ "$BUILD" = go ] || node_ok || die "Node.js 22 or newer is required on macOS (brew install node, or nodejs.org), and was not found; or install the Go build with --build go"
  say "installing the release binary as a launchd daemon"

  tag="$(resolve_agent_tag)" || exit 1
  work="$(mktemp -d)"
  if [ "$BUILD" = go ]; then
    artifact="realuptime-agent-go-${tag#agent-}-darwin-$(binary_arch)"
  else
    artifact="realuptime-agent-${tag#agent-}.tgz"
  fi
  say "downloading $tag ($artifact)"
  curl -fsSL -o "$work/SHA256SUMS" "$RELEASE_BASE/$tag/SHA256SUMS"
  curl -fsSL -o "$work/SHA256SUMS.sig" "$RELEASE_BASE/$tag/SHA256SUMS.sig" || : > "$work/SHA256SUMS.sig"
  if [ "$BUILD" = go ] && ! grep -q " $artifact\$" "$work/SHA256SUMS"; then
    die "$tag has no Go build for macOS $(uname -m); install without --build go"
  fi
  curl -fsSL -o "$work/$artifact" "$RELEASE_BASE/$tag/$artifact"
  verify_release "$work/$artifact" "$work/SHA256SUMS" "$work/SHA256SUMS.sig"

  as_root launchctl bootout "system/$MAC_LABEL" 2>/dev/null || true
  as_root mkdir -p "$MAC_INSTALL_DIR" "$MAC_ENV_DIR"
  if [ "$BUILD" = go ]; then
    as_root mkdir -p "$MAC_INSTALL_DIR/bin"
    as_root install -m 0755 "$work/$artifact" "$MAC_INSTALL_DIR/bin/realuptime-agent"
    mac_exec="$MAC_INSTALL_DIR/bin/realuptime-agent"
  else
    as_root tar -xzf "$work/$artifact" -C "$MAC_INSTALL_DIR" --strip-components=1
    mac_exec="$(command -v node) $MAC_INSTALL_DIR/dist/agent.js"
  fi
  as_root chown -R root:wheel "$MAC_INSTALL_DIR"

  # The token lives in a file only the service user can read, sourced by the
  # daemon's shell. It is never in the plist (world-readable) or on a command line.
  tmp="$(mktemp)"
  {
    printf 'REALUPTIME_TOKEN=%s\n' "$(sh_quote "$TOKEN")"
    [ -n "$URL" ] && printf 'REALUPTIME_URL=%s\n' "$(sh_quote "$URL")"
    [ -n "$CLUSTER" ] && printf 'REALUPTIME_CLUSTER=%s\n' "$(sh_quote "$CLUSTER")"
    [ -n "$NODE_LABEL" ] && printf 'REALUPTIME_NODE=%s\n' "$(sh_quote "$NODE_LABEL")"
    true
  } > "$tmp"
  as_root install -m 0600 "$tmp" "$MAC_ENV_FILE"
  as_root chown nobody:wheel "$MAC_ENV_FILE"
  rm -f "$tmp"
  as_root touch "$MAC_LOG"
  as_root chown nobody:wheel "$MAC_LOG"

  tmpplist="$(mktemp)"
  cat > "$tmpplist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$MAC_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>set -a; . $MAC_ENV_FILE; set +a; exec $mac_exec</string>
  </array>
  <key>UserName</key>
  <string>nobody</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$MAC_LOG</string>
  <key>StandardErrorPath</key>
  <string>$MAC_LOG</string>
</dict>
</plist>
PLIST
  as_root install -m 0644 "$tmpplist" "$MAC_PLIST"
  as_root chown root:wheel "$MAC_PLIST"
  rm -f "$tmpplist"
  rm -rf "$work"

  as_root launchctl bootstrap system "$MAC_PLIST"
  as_root launchctl enable "system/$MAC_LABEL"
  as_root launchctl kickstart -k "system/$MAC_LABEL"
  say "done. The agent runs as the launchd daemon $MAC_LABEL (log: $MAC_LOG); it appears in the dashboard within a minute."
}

case "$METHOD" in
  docker) install_docker ;;
  systemd) install_systemd ;;
  launchd) install_launchd ;;
  *) die "unknown --method $METHOD (docker|systemd|launchd)" ;;
esac
