T=$(tail -1 /c/Users/ADMIN/AppData/Local/Temp/claude/41652081a3fb765a/50b28f42-f5d6-457b-8e59-40e82c8907c5/scratchpad/tok.txt | tr -d '\r')
export FB_SESSION=$T PYTHONIOENCODING=utf-8 VAR=gpt
PY=/e/FLOW-BY-QB-main/agent/.venv/Scripts/python.exe
$PY run_case.py gen $(cat ca1-fall-valentine/job_id.txt) ca1-fall-valentine > ca1-gpt.log 2>&1 &
sleep $((30 + RANDOM % 31))
$PY run_case.py gen $(cat ca2-red-easter/job_id.txt) ca2-red-easter > ca2-gpt.log 2>&1
wait
tail -3 ca1-gpt.log ca2-gpt.log
