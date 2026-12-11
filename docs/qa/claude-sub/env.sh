cd /opt/flowboard
grep -q '^FLOWBOARD_CLAUDE_VIA=' .env || printf '\n# Owner 11/12: Claude chay tren may chinh (goi sub Orca) qua /api/llm-queue; 9router ben duoi = du phong\nFLOWBOARD_CLAUDE_VIA=main_pc\nFLOWBOARD_CLAUDE_VISION_MODEL=claude-opus-5-5\nFLOWBOARD_CLAUDE_TEXT_MODEL=claude-sonnet-5-5\n' >> .env
chmod 600 .env
grep -c '^FLOWBOARD_CLAUDE_' .env
/opt/flowboard/deploy/deploy.sh 2>&1 | tail -2
