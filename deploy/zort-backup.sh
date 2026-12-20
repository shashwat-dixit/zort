#!/usr/bin/env bash
# Nightly zort backup to S3 (zort-hosted-pilot-approach.md D6). Run as root by zort-backup.timer.
# Uses the instance profile through IMDSv2 and curl's SigV4 signing, so the host needs no AWS CLI.
set -euo pipefail
BUCKET=zort-backups-425476163709
REGION=ap-south-1
day=$(date -u +%F)
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

docker exec zort node server/backup.mjs >/dev/null
docker cp zort:/data/backup.sqlite "$tmp"
docker exec zort rm -f /data/backup.sqlite

imds=http://169.254.169.254/latest
token=$(curl -fsS -X PUT "$imds/api/token" -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')
role=$(curl -fsS -H "X-aws-ec2-metadata-token: $token" "$imds/meta-data/iam/security-credentials/")
creds=$(curl -fsS -H "X-aws-ec2-metadata-token: $token" "$imds/meta-data/iam/security-credentials/$role")
read -r key secret session < <(python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["AccessKeyId"], d["SecretAccessKey"], d["Token"])' <<<"$creds")

# Credentials go through curl's config on stdin, not the command line.
printf 'user = "%s:%s"\nheader = "x-amz-security-token: %s"\n' "$key" "$secret" "$session" \
  | curl -fsS -K - --aws-sigv4 "aws:amz:$REGION:s3" \
      -H 'x-amz-server-side-encryption: AES256' \
      -T "$tmp" "https://$BUCKET.s3.$REGION.amazonaws.com/zort/$day.sqlite"

docker exec zort sh -c 'date -u +%FT%TZ > /data/backup-ok'
echo "Backed up zort/$day.sqlite"
