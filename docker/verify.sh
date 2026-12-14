#!/usr/bin/env sh
# Thorough post-deploy verification for the WorkNest docker-compose stack.
# Usage:  docker compose up --build -d && ./docker/verify.sh
set -eu

APP_URL="${APP_URL:-http://localhost:8080}"
DB_CONTAINER="${DB_CONTAINER:-worknest-db}"
BASE44_APP_ID="${BASE44_APP_ID:-6a911feea78e049e1a1003f4}"

pass=0; fail=0
ok()   { pass=$((pass+1)); echo "  PASS: $1"; }
bad()  { fail=$((fail+1)); echo "  FAIL: $1"; }

echo "== 1. Application container =="
code=$(curl -s -o /dev/null -w "%{http_code}" "$APP_URL/")
if [ "$code" = "200" ]; then
  ok "app responds 200 on $APP_URL/"
else
  bad "app responded $code"
fi

html=$(curl -s "$APP_URL/")
if echo "$html" | grep -q 'id="root"'; then
  ok "SPA root element present"
else
  bad "SPA root element missing"
fi

js=$(echo "$html" | grep -o 'assets/index-[^"]*\.js' | head -1)
css=$(echo "$html" | grep -o 'assets/index-[^"]*\.css' | head -1)
if [ -n "$js" ] && [ "$(curl -s -o /dev/null -w "%{http_code}" "$APP_URL/$js")" = "200" ]; then
  ok "JS bundle served ($js)"
else
  bad "JS bundle not served"
fi
if [ -n "$css" ] && [ "$(curl -s -o /dev/null -w "%{http_code}" "$APP_URL/$css")" = "200" ]; then
  ok "CSS bundle served ($css)"
else
  bad "CSS bundle not served"
fi

# SPA fallback: any client-side route must return the app shell
if [ "$(curl -s -o /dev/null -w "%{http_code}" "$APP_URL/dashboard")" = "200" ]; then
  ok "SPA fallback works (/dashboard returns app shell)"
else
  bad "SPA fallback broken"
fi

# The bundle must be built with the real Base44 app id baked in
# (VITE_BASE44_APP_ID). If it is missing, the SDK calls /api/apps/null/... and
# every auth/data request fails.
if curl -s "$APP_URL/$js" | grep -q "$BASE44_APP_ID"; then
  ok "app id baked into JS bundle ($BASE44_APP_ID)"
else
  bad "app id NOT found in JS bundle — rebuild with VITE_BASE44_APP_ID"
fi

echo "== 2. Deployment freshness (stale-image detection) =="
# deploy-info.json only exists in images built from the fixed Dockerfile.
# If it is missing, an OLD image (pre-405-fix) is still running — the #1
# cause of "still seeing 405 after pulling the fix". docker compose up -d
# does not rebuild existing images; run docker/redeploy.sh.
info=$(curl -s "$APP_URL/deploy-info.json")
if echo "$info" | grep -q '"api_reverse_proxy":true'; then
  ok "running image includes the 405 fix — $(echo "$info" | head -c 200)"
else
  bad "deploy-info.json missing => STALE IMAGE running (built before the 405 fix)."
  bad "fix: git pull && docker/redeploy.sh   (or: docker compose build --no-cache app && docker compose up -d)"
fi

echo "== 3. Base44 backend reverse proxy (the 405 signup fix) =="
# The frontend calls relative /api/... paths. The nginx reverse proxy must
# forward them to the real Base44 backend — a static-only server answers
# POST /api/... with 405 Method Not Allowed, which is exactly what broke
# account creation before this proxy existed. We probe a POST to the register
# endpoint: anything other than 405/404 means we reached the real backend
# (a 200/400 response with a JSON body comes from Base44 itself).
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" \
  "$APP_URL/api/apps/$BASE44_APP_ID/auth/login")
case "$code" in
  200|400|401|403) ok "POST /api/... is proxied to the Base44 backend (HTTP $code)" ;;
  405|404) bad "POST /api/... answered $code — reverse proxy NOT working (this is the 405 signup bug)" ;;
  *) bad "POST /api/... answered $code — check the reverse proxy and BASE44_BACKEND_URL" ;;
esac

# The proxied response must be real Base44 JSON, not the SPA shell
body=$(curl -s -X POST -H "Content-Type: application/json" \
  "$APP_URL/api/apps/$BASE44_APP_ID/auth/login")
if echo "$body" | grep -q "error_type\|access_token\|detail"; then
  ok "API responses come from the Base44 backend (JSON body, not SPA shell)"
else
  bad "API response is not Base44 JSON — got: $(echo "$body" | head -c 80)"
fi

echo "== 4. Database container =="
tables=$(docker exec "$DB_CONTAINER" psql -U worknest -d worknest -tA \
  -c "SELECT COUNT(*) FROM pg_catalog.pg_tables WHERE schemaname='public'")
if [ "$tables" -ge 80 ]; then
  ok "schema restored ($tables tables)"
else
  bad "expected ~86 tables, got $tables"
fi

records=$(docker exec "$DB_CONTAINER" psql -U worknest -d worknest -tA \
  -c 'SELECT COUNT(*) FROM "Employee"')
if [ "$records" -ge 20 ]; then
  ok "Employee data restored ($records rows)"
else
  bad "Employee rows: $records"
fi

branches=$(docker exec "$DB_CONTAINER" psql -U worknest -d worknest -tA \
  -c 'SELECT COUNT(*) FROM "Branch"')
if [ "$branches" -ge 3 ]; then
  ok "Branch data restored ($branches rows)"
else
  bad "Branch rows: $branches"
fi

total=$(docker exec "$DB_CONTAINER" psql -U worknest -d worknest -tA \
  -c 'SELECT COUNT(*) FROM "PayrollRun"')
if [ "$total" -ge 1 ]; then
  ok "Payroll data restored ($total rows)"
else
  bad "PayrollRun rows: $total"
fi

echo "== 5. Integrity =="
orphans=$(docker exec "$DB_CONTAINER" psql -U worknest -d worknest -tA \
  -c 'SELECT COUNT(*) FROM "Employee" e LEFT JOIN "Branch" b ON e.branch_id = b.id WHERE e.branch_id IS NOT NULL AND b.id IS NULL')
if [ "$orphans" = "0" ]; then
  ok "no orphaned employee->branch references"
else
  bad "$orphans orphaned references"
fi

echo ""
echo "Verification complete: $pass passed, $fail failed."
[ "$fail" -eq 0 ]
