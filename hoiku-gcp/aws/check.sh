#!/bin/sh
# 架空の ARN でテンプレート生成のみ。AWS の認証情報は使わない。
set -eu
cd "$(dirname "$0")"
export AWS_EC2_METADATA_DISABLED=true
./node_modules/.bin/cdk synth --quiet --no-lookups -c baseUrl=https://trial.invalid \
 -c certArn=arn:aws:acm:ap-northeast-1:000000000000:certificate/00000000-0000-0000-0000-000000000000 \
 -c aiSecretArn=arn:aws:secretsmanager:ap-northeast-1:000000000000:secret:AiTest-123456 -c aiModel=example \
 -c loginSecretArn=arn:aws:secretsmanager:ap-northeast-1:000000000000:secret:LoginTest-123456 \
 -c operatorEmails=test@example.invalid
