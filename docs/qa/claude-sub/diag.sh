cd /opt/flowboard
echo "== .env keys (values hidden)"
grep -n -i -E '9router|ANTHROPIC|CLAUDE|_MODEL|OPENAI_BASE|BASE_URL' .env | sed -E 's/=(.{0,12}).*/=\1.../'
echo "== storage json mentioning 9router"
grep -rl -i 9router storage/*.json storage/*/*.json 2>/dev/null | head
echo "== container"
docker compose exec -T flowboard sh -c 'echo HOME=$HOME; which claude node; claude --version 2>&1|head -1; ls -la $HOME/.claude 2>&1 | head -5; ls -la $HOME/.flowboard 2>&1|head; env | grep -i -E "9router|monnei" | sed -E "s/=.*/=.../"'
