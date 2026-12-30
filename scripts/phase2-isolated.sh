#!/usr/bin/env bash
# Disposable localhost-only PostgreSQL; never uses ambient Cloud connection variables.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
: "${PGBIN:?Set PGBIN to the directory containing initdb, pg_ctl, createdb and psql}"
WORK=$(mktemp -d /tmp/suite-phase2-run.XXXXXX)
PORT=${PHASE2_PORT:-54410}
CATPORT=$((PORT+1))
PGUSER_LOCAL=$(id -un)
RUN=()
if [ "$(id -u)" = 0 ]; then PGUSER_LOCAL=nobody; RUN=(runuser -u nobody --); chown nobody "$WORK"; fi
unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE SUPABASE_DB_URL
export PGSSLMODE=disable
stop() {
  for dir in main catalog; do "${RUN[@]}" "$PGBIN/pg_ctl" -D "$WORK/$dir" -m immediate stop >/dev/null 2>&1 || true; done
  echo "Evidence: $WORK"
}
trap stop EXIT
for dir in main catalog; do
  "${RUN[@]}" "$PGBIN/initdb" -D "$WORK/$dir" -A trust --no-locale > "$WORK/$dir-init.log"
  p=$PORT; [ "$dir" != catalog ] || p=$CATPORT
  "${RUN[@]}" "$PGBIN/pg_ctl" -D "$WORK/$dir" -l "$WORK/$dir-server.log" -o "-p $p -h 127.0.0.1 -k $WORK" start
 done
"$PGBIN/createdb" -h 127.0.0.1 -p "$CATPORT" -U "$PGUSER_LOCAL" suite_catalog_test
for db in invite_security_test suite_launch_test suite_limits_test suite_provider_test suite_owner_test suite_phase2_test suite_p04_test suite_p06_test suite_p07_test; do
  "$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U "$PGUSER_LOCAL" "$db"
done
# Owner tests need the actual schema; initialize it from the same isolated platform fixture.
python3 - "$WORK/setup.sql" <<'PY'
import re, pathlib, sys
source=pathlib.Path('src/test/launch-flow.integration.test.ts').read_text()
platform=re.search(r'const platform = `([\s\S]*?)`;',source).group(1)
sql=platform+'\n'+ '\n'.join(p.read_text().replace('--> statement-breakpoint','') for p in sorted(pathlib.Path('drizzle/migrations').glob('*.sql')))
pathlib.Path(sys.argv[1]).write_text(sql)
PY
"$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U "$PGUSER_LOCAL" -d suite_owner_test -v ON_ERROR_STOP=1 -f "$WORK/setup.sql" > "$WORK/owner-setup.log" 2>&1
export SUPABASE_DB_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_owner_test?sslmode=disable"
export CATALOG_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$CATPORT/suite_catalog_test?sslmode=disable"
export INVITE_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/invite_security_test?sslmode=disable"
export LAUNCH_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_launch_test?sslmode=disable"
export PLAN_LIMITS_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_limits_test?sslmode=disable"
export PROVIDER_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_provider_test?sslmode=disable"
export PHASE2_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_phase2_test?sslmode=disable"
export P04_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_p04_test?sslmode=disable"
export P06_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_p06_test?sslmode=disable"
export P07_TEST_DATABASE_URL="postgres://$PGUSER_LOCAL@127.0.0.1:$PORT/suite_p07_test?sslmode=disable"
set +e
bun run test --maxWorkers=2 "$@" > "$WORK/tests.log" 2>&1
STATUS=$?
cat "$WORK/tests.log"
exit "$STATUS"
