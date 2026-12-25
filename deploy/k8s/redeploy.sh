#!/bin/bash
# Build the website from a commit and (re)deploy it to OrbStack Kubernetes behind Envoy. Only touches 2010scape-web objects.
# usage: deploy/k8s/redeploy.sh [deploy [git-ref]] | status | check
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD NS=2010scape-web APP=2010scape-web PORT=8480
W=$ROOT/local/k8s                                       # ignored: rendered manifest, credentials, leaf key
CA_CERT=${CA_CERT:-$HOME/.lan-tls/ca.pem} CA_KEY=${CA_KEY:-$HOME/.lan-tls/ca.key}  # the CA key is only read to sign
ARCHIVE=${WEBSITE_ARCHIVE_ROOT:-$ROOT/local/website-reference/2010-07-18}
K="kubectl --context ${KUBE_CONTEXT:-orbstack} -n $NS"
D="docker --context ${DOCKER_CTX:-orbstack}"
umask 077; mkdir -p "$W/tls"

ts_name() { command -v tailscale >/dev/null && tailscale status --json 2>/dev/null | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null || true; }
# Every name the site is reached by: certificate SANs and accepted form origins. EXTRA_NAMES="a,b" adds names.
names() { { echo 127.0.0.1; echo localhost; echo "$(scutil --get LocalHostName).local"; local i; for i in $(ifconfig -l | tr ' ' '\n' | grep -E '^(en|utun)'); do ifconfig "$i" | awk '/inet /{print $2}'; done; ts_name; tr , '\n' <<<"${EXTRA_NAMES:-}"; } | sed '/^$/d' | sort -u; }
sans() { names | awk '{print ($0 ~ /^[0-9.]+$/ ? "IP:" : "DNS:") $0}' | paste -sd, -; }
origins() { names | awk -v p=$PORT '{print "https://" $0 ":" p}' | paste -sd, -; }

cert() {
  local s d; s=$(sans)
  if [ -f "$W/tls/tls.crt" ] && [ "$s" = "$(cat "$W/tls/sans")" ] && openssl x509 -in "$W/tls/tls.crt" -noout -checkend 2592000 >/dev/null; then return; fi
  echo "issuing certificate: $s"
  d=$(mktemp -d "$W/tls/.issue.XXXXXX")
  printf '%s\n' '[req]' 'prompt=no' 'distinguished_name=dn' '[dn]' "CN=$APP" '[ext]' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature,keyEncipherment' \
    'extendedKeyUsage=serverAuth' 'subjectKeyIdentifier=hash' 'authorityKeyIdentifier=keyid,issuer' "subjectAltName=$s" > "$d/cnf"
  openssl req -new -newkey rsa:2048 -nodes -keyout "$d/tls.key" -out "$d/csr" -config "$d/cnf" 2>/dev/null
  openssl x509 -req -in "$d/csr" -CA "$CA_CERT" -CAkey "$CA_KEY" -CAcreateserial -CAserial "$d/srl" -days 397 -sha256 -extfile "$d/cnf" -extensions ext -out "$d/leaf.crt" 2>/dev/null
  openssl verify -CAfile "$CA_CERT" "$d/leaf.crt" >/dev/null
  cat "$d/leaf.crt" "$CA_CERT" > "$W/tls/tls.crt"; mv "$d/tls.key" "$W/tls/"; echo "$s" > "$W/tls/sans"; rm -r "$d"
}

# Passwords are generated once and kept while the database volume exists.
secrets() {
  $K get secret $APP-secrets >/dev/null 2>&1 && return
  [ -f "$W/credentials.json" ] || bun -e 'const r=()=>Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");console.log(JSON.stringify({adminPassword:r(),databasePassword:r()},null,2))' > "$W/credentials.json"
  bun -e 'const c=await Bun.file(process.argv[1]).json();console.log(JSON.stringify({apiVersion:"v1",kind:"Secret",metadata:{name:"2010scape-web-secrets",namespace:"2010scape-web"},stringData:{POSTGRES_PASSWORD:c.databasePassword,DATABASE_URL:`postgres://2010scape:${c.databasePassword}@2010scape-web-postgres:5432/2010scape_web`,ADMIN_PASSWORD_HASH:await Bun.password.hash(c.adminPassword)}}))' "$W/credentials.json" | $K create -f - >/dev/null
}

deploy() {
  local ref sha img src=$W/src m=$W/app.yaml
  [ -f "$ARCHIVE/www.runescape.com/index.html" ] || { echo "no website archive at $ARCHIVE (local/README.md)"; exit 1; }
  ref=$(git rev-parse --verify "${1:-HEAD}^{commit}"); sha=$(git rev-parse --short=10 "$ref"); img=$APP:$sha
  rm -rf "$src"; mkdir -p "$src"; (umask 022; git archive "$ref" | tar -x -C "$src")   # a commit, never the working tree
  $D build -t "$img" "$src"; rm -rf "$src"
  sed -e "s|__IMAGE__|$img|" -e "s|__ORIGINS__|$(origins)|" -e "s|__ARCHIVE__|$ARCHIVE|" -e "s|__CONFIG_SHA__|$({ origins; $K get secret 2010scape-web-game-api -o jsonpath='{.metadata.resourceVersion}' 2>/dev/null || true; } | shasum -a 256 | cut -c1-16)|" deploy/k8s/app.yaml > "$m"
  kubectl --context "${KUBE_CONTEXT:-orbstack}" create namespace $NS >/dev/null 2>&1 || true
  cert
  $K create secret tls $APP-tls --cert="$W/tls/tls.crt" --key="$W/tls/tls.key" --dry-run=client -o yaml | $K apply -f -
  secrets
  $K apply -f "$m" -f deploy/k8s/gateway.yaml
  $K rollout status statefulset/$APP-postgres --timeout=180s
  $K rollout status deploy/$APP --timeout=180s
  check
}

check() {
  local n path rc=0
  for _ in $(seq 60); do curl -sf --max-time 3 --cacert "$CA_CERT" "https://127.0.0.1:$PORT/readyz" -o /dev/null && break; sleep 1; done
  for n in $(names); do
    curl -sf --max-time 5 --cacert "$CA_CERT" "https://$n:$PORT/readyz" -o /dev/null && echo "https://$n:$PORT/ ok" || { echo "https://$n:$PORT/ FAILED"; rc=1; }
  done
  for path in / /play /news /devblog /forums /grand-exchange /hiscores /status /site-overrides.css; do
    curl -s --max-time 10 --cacert "$CA_CERT" "https://127.0.0.1:$PORT$path" -o /dev/null -w "$path %{http_code}\n"
  done
  return $rc
}

case "${1:-deploy}" in
  deploy) deploy "${2:-HEAD}";;
  status) $K get deploy,statefulset,pod,svc,pvc,gateway,httproute;;
  check) check;;
  *) grep -m1 "^# usage" "$0"; exit 2;;
esac
