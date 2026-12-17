#!/bin/bash
# One-time cutover on the Shanghai host. The old site remains available.
set -eu
host=www.nepqaq.asia
ip=${1:?Expected public IPv4 address}
enabled=/etc/nginx/sites-enabled
base=/etc/nginx/sites-available
exec 9>/run/seno-activate.lock
flock -n 9 || exit 0
if test -f "$enabled/seno-https"; then exit 0; fi
for resolver in @keira.ns.cloudflare.com @matt.ns.cloudflare.com ""; do
    test "$(dig $resolver "$host" A +short +time=4 +tries=1)" = "$ip" || exit 0
    test -z "$(dig $resolver "$host" AAAA +short +time=4 +tries=1)" || exit 0
done
curl --fail --silent --max-time 6 http://127.0.0.1:18800/api/health | grep -q '"ok":true'
curl --fail --silent --max-time 6 http://127.0.0.1:18800/api/cloud/status | grep -q '"storage":"sqlite"'
curl --fail --silent --max-time 6 http://127.0.0.1:18800/ | grep 'id="site-icp"' >/dev/null
# Bound ACME retries in case a provider is still propagating DNS.
marker=/var/lib/letsencrypt/seno-attempt
mkdir -p /var/lib/letsencrypt
if test -f "$marker" && test -n "$(find "$marker" -mmin -30)"; then exit 0; fi
touch "$marker"
certbot certonly --webroot -w /var/www/seno-acme -d "$host" --non-interactive \
    --agree-tos --register-unsafely-without-email --keep-until-expiring
mv "$enabled/seno-stage" "$base/seno-stage"
mv "$enabled/seno-tls-check" "$base/seno-tls-check"
ln -s "$base/seno-https" "$enabled/seno-https"
if ! nginx -t || ! systemctl reload nginx; then
    unlink "$enabled/seno-https"
    mv "$base/seno-stage" "$enabled/seno-stage"
    mv "$base/seno-tls-check" "$enabled/seno-tls-check"
    exit 1
fi
sleep 2
curl --fail --silent --resolve "$host:443:127.0.0.1" "https://$host/api/health" | grep -q '"ok":true'
curl --fail --silent --resolve "$host:443:127.0.0.1" "https://$host/api/cloud/status" | grep -q '"storage":"sqlite"'
systemctl disable --now seno-activate.timer
