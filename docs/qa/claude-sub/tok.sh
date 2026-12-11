cd /opt/flowboard
T=$(grep -E '^CLAUDE_CODE_OAUTH_TOKEN=' .env | cut -d= -f2- | tr -d '"\r')
echo "len=${#T} prefix=${T:0:14}"
[ -n "$T" ] && curl -s -m 20 -H "Authorization: Bearer $T" -H "anthropic-beta: oauth-2025-04-20" https://api.anthropic.com/api/oauth/profile | python3 -c "import sys,json;d=json.load(sys.stdin);a=d.get('account',{});o=d.get('organization',{});print('email',a.get('email'),'org',o.get('name'),o.get('organization_type'), d.get('error'))" 2>&1 | head -3
