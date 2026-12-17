#!/bin/bash
# Activate HTTPS on the Shanghai host after public DNS has converged.
set -eu
ip=${1:?Expected public IPv4 address}
enabled=/etc/nginx/sites-enabled
base=/etc/nginx/sites-available
exec 9>/run/seno-activate.lock
flock -n 9 || exit 0
# Use the current delegation, including after a change of DNS provider.
# Fail closed on SERVFAIL / NXDOMAIN, even for the expected empty AAAA answer.
check_dns() {
    local resolver=$1 type answer
    for type in A AAAA; do
        answer=$(dig ${resolver:+"@$resolver"} "$host" "$type" +time=4 +tries=1 +noall +comments +answer) || return 1
        grep -q 'status: NOERROR,' <<<"$answer" || return 1
        if [[ -n "$resolver" ]]; then
            grep -Eq '^;; flags: .* aa[ ;]' <<<"$answer" || return 1
        fi
        if [[ "$type" == A ]]; then
            [[ $(awk '$4=="A"{print $5}' <<<"$answer") == "$ip" ]] || return 1
        else
            [[ -z $(awk '$4=="AAAA"{print $5}' <<<"$answer") ]] || return 1
        fi
    done
}
# Serve the old hostnames only after each has moved to this machine.
# A failing validation on one hostname must not prevent another from starting.
# A recursive resolver can retain the previous delegation for hours. Require
# matching referrals from two parent nameservers and check every delegated NS.
zone=nepqaq.asia
delegation=""
confirmed=0
while read -r parent; do
    [[ "$parent" =~ ^[a-zA-Z0-9.-]+\.$ ]] || continue
    referral=$(dig "@$parent" "$zone" NS +norecurse +time=3 +tries=1 +noall +authority |
        awk -v zone="$zone." '$1==zone && $4=="NS"{print tolower($5)}' | sort -u)
    [[ -n "$referral" ]] || continue
    [[ -z "$delegation" || "$delegation" == "$referral" ]] || exit 0
    delegation=$referral
    confirmed=$((confirmed+1))
    if (( confirmed == 2 )); then break; fi
done < <(dig asia. NS +short +time=4 +tries=1 | sort -u)
(( confirmed == 2 )) || exit 0
mapfile -t servers <<<"$delegation"
(( ${#servers[@]} >= 2 )) || exit 0
for server in "${servers[@]}"; do
    [[ "$server" =~ ^[a-zA-Z0-9.-]+\.$ ]] || exit 0
done
activate_host() {
    local host=$1 site=$2 server marker
    if ! test -f "$enabled/$site"; then
        for server in "${servers[@]}"; do check_dns "$server" || return 0; done
        curl -fsS --max-time 6 http://127.0.0.1:18766/api/health | grep -q '"ok":true'
        curl -fsS --max-time 6 http://127.0.0.1:18767/api/cloud/status | grep -q '"storage":"sqlite"'
        grep -q 'id="site-icp"' /opt/se-no/current/public/index.html
        mkdir -p /var/lib/letsencrypt
        marker=/var/lib/letsencrypt/seno-attempt-$host
        if test -f "$marker" && test -n "$(find "$marker" -mmin -20)"; then return 0; fi
        touch "$marker"
        certbot certonly --webroot -w /var/www/seno-acme -d "$host" --cert-name "$host" --non-interactive \
            --agree-tos --register-unsafely-without-email --keep-until-expiring
        if [[ "$site" == seno-https ]]; then
            mv "$enabled/seno-stage" "$base/seno-stage"
            mv "$enabled/seno-tls-check" "$base/seno-tls-check"
        else
            # Only duplicate the named vhost. The www site owns the global rate limit zones.
            {
                echo 'server {'
                sed -n '/^    listen 443 ssl http2;/,$p' "$base/seno-https" |
                    sed -e "s/server_name www.nepqaq.asia;/server_name $host;/" \
                        -e "s|/live/www.nepqaq.asia/|/live/$host/|g"
            } > "$base/$site"
        fi
        ln -s "$base/$site" "$enabled/$site"
        if ! nginx -t || ! systemctl reload nginx; then
            unlink "$enabled/$site"
            if [[ "$site" == seno-https ]]; then
                mv "$base/seno-stage" "$enabled/seno-stage"
                mv "$base/seno-tls-check" "$enabled/seno-tls-check"
            fi
            return 1
        fi
        sleep 2
    fi
    curl -fsS --max-time 8 --resolve "$host:443:127.0.0.1" "https://$host/api/health" | grep -q '"ok":true'
    curl -fsS --max-time 8 --resolve "$host:443:127.0.0.1" "https://$host/api/cloud/status" | grep -q '"storage":"sqlite"'
}

activate_host www.nepqaq.asia seno-https
test -f "$enabled/seno-https" || exit 0
activate_host jpop.nepqaq.asia seno-legacy
activate_host dev.jpop.nepqaq.asia seno-legacy-dev
if test -f "$enabled/seno-legacy" && test -f "$enabled/seno-legacy-dev"; then
    systemctl disable --now seno-activate.timer
fi
