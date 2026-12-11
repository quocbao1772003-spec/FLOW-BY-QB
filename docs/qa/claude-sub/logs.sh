cd /opt/flowboard
docker compose logs --since 40m flowboard 2>&1 | grep -E "llm-queue|9router fallback|claude_cli: 9router" | sed -E 's/^[^|]*\| //' | cut -c1-170 | tail -25
