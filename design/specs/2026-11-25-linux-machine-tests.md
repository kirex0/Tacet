# Spec 2: Tests to run on the Linux machine

Written 2026-11-25 for an agent working on the owner's spare Linux machine. It assumes the machine was set up by following `2026-11-25-linux-machine-setup.md` in this folder: read that first, including its rules, which apply here unchanged.

## What this is for

Tacet's new hosted mode was built and reviewed, and its automated tests pass. Three things have still never been tried by anyone:

- anything against AWS Emulator, the local mock of AWS;
- sign-in with tokens from a sign-in service that Tacet's own tests did not make (here, the emulator's Cognito);
- the whole thing on a machine other than the one it was built on.

Your job is to run every test below, compare each result with what this spec expects, and report exactly what you saw. **A result that differs from the expectation is the most useful thing you can bring back.** Do not adjust anything to make a test pass.

## How to read the expectations

Every test says how firm its expectation is:

| Mark | Meaning |
|---|---|
| **Seen** | The author ran this on 2026-11-25 (Linux, Node 22.23.5), from the commands in this document as written, and saw exactly this result. A different result on your machine is a real finding. |
| **Unseen** | Nobody has run this. The expectation comes from documentation or from the emulator's issue tracker. A different result is likely enough; record it precisely. |
| **Known gap** | A weakness that is already known and written down. The test confirms it is still there. If it has gone, say so. |

Record each test as **pass** (matches), **differs** (give the actual result) or **not run** (give the reason).

## Rules for this spec

In addition to the setup spec's rules:

- **Run the groups in order.** Later groups assume the state earlier ones leave.
- **Change nothing in the Tacet checkout.** Group A must end with `git status --short` printing nothing.
- **Restore the default state after each group that changes it** (groups D, E and F say how).
- **Tokens stay in shell variables.** The scripts below are written so that no token is printed. Keep it that way if you run a command by hand.
- **If a test hangs for more than five minutes, stop it, record "hung", and move on.**

## Group A: the repository's own checks

No gateway or emulator is needed. Run from the Tacet checkout in a shell **without** `emulator-env.sh` sourced.

```bash
. ~/tacet-lab/env.sh && cd "$TACET_HOME"
git log --oneline -1 && git status --short
npm run typecheck
npm test 2>&1 | tee "$LAB/logs/npm-test.log" | grep -E '^# (tests|pass|fail|cancelled|skipped)'
grep -E '^not ok' "$LAB/logs/npm-test.log" | head -20
npm run build
npm run test:cloud 2>&1 | grep -E '^# (tests|pass|fail|skipped)'
git status --short
```

| ID | Test | Expected | Mark |
|---|---|---|---|
| A1 | `npm run typecheck` | Ends with no error output, exit 0 | Seen |
| A2 | `npm test` | `# fail 0` and `# cancelled 0`. The author saw `# tests 703`, `# pass 702`, `# skipped 1`, with the GUI built as the setup spec leaves it. The run takes about three minutes. A later commit may have more tests; what matters is zero failures. | Seen |
| A3 | `npm run build` | Ends with `✓ built in ...` and exit 0. Warnings about chunk size are normal. | Seen |
| A4 | `npm run test:cloud` with nothing set up | `# pass 0`, `# fail 0`, `# skipped 2`: the emulator check skips itself | Seen |
| A5 | `git status --short` at the end | Prints nothing | Seen |

A2 must be run on a commit that includes the fix "Let the fall-through test pass whether or not the GUI is built". Check with `git log --oneline | grep -c 'whether or not the GUI is built'`, which must print `1`; without it one test, "another provider does not get these routes", fails once the GUI is built, and that is already known.

If A2 has failures, list every `not ok` line and keep `npm-test.log`. Tacet had only been run on Windows before this work, so a Linux-only failure is plausible and worth reporting in full. Carry on with the other groups either way.

`npm run build` leaves the built GUI in `dist/`, which the later groups use. Do not delete it. It is ignored by git, so A5 still prints nothing.

## Group B: the emulator

Needs the emulator running. Use a shell with `emulator-env.sh` sourced.

```bash
. ~/tacet-lab/env.sh && . "$LAB/emulator-env.sh"
curl -s --cacert "$AWS_CA_BUNDLE" https://127.0.0.1:9297/__admin/health; echo
aws sts get-caller-identity --query '[Account,Arn]' --output text
for CALL in "dynamodb list-tables" "s3api list-buckets" "secretsmanager list-secrets" "sqs list-queues" \
            "sns list-topics" "scheduler list-schedule-groups" "logs describe-log-groups" \
            "cognito-idp list-user-pools --max-results 10" "ecs list-clusters"; do
  if OUT=$(aws $CALL --output json 2>&1); then echo "ok      $CALL"; else echo "FAILED  $CALL :: $(echo "$OUT" | tail -1)"; fi
done
```

| ID | Test | Expected | Mark |
|---|---|---|---|
| B1 | Health | `ok` | Unseen |
| B2 | Identity | `000000000000` and `arn:aws:iam::000000000000:user/emulator` | Unseen |
| B3 | One read call to each of nine services | `ok` for each. These are the services a later, cloud-backed Tacet would use. | Unseen |

- If B2 prints any other account, **stop everything**: the shell is pointed at real AWS.
- For B3, a failure that mentions HTTP 501 or `NotImplemented` means the emulator has not built that operation. Record which. It is not an error on your side.

## Group C: the hosted gateway

Needs the gateway running with the default settings (`node "$LAB/write-settings.mjs"` with no arguments, then `start-gateway.sh`). This group does not need the emulator.

Write the runner, then run it. It prints one line per test and a summary, and never prints a token.

```bash
cat > "$LAB/gateway-tests.sh" <<'EOF'
#!/usr/bin/env bash
# Runs the hosted-gateway tests of group C. Prints: <ID> <pass|DIFFERS|info> <what> [expected -> actual]
set -uo pipefail
. "$HOME/tacet-lab/env.sh"
G="$GATEWAY"; KEY=$(cat "$LAB/secrets/server-key"); JAR=$(mktemp); HDR=$(mktemp); FAILS=0
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
field() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))$1" 2>/dev/null; }
check() { if [ "$3" = "$4" ]; then echo "$1 pass     $2"; else echo "$1 DIFFERS  $2  expected [$3] -> actual [$4]"; FAILS=$((FAILS+1)); fi; }
info()  { echo "$1 info     $2  -> [$3]"; }
J='Content-Type: application/json'

# --- sign-in with a pass
check C01 "health answers ok without signing in"            "ok"     "$(curl -s $G/healthz)"
check C02 "meta reports hosted mode"                        "hosted" "$(curl -s $G/v1/meta | field .result.mode)"
check C03 "meta says passes are on"                         "true"   "$(curl -s $G/v1/meta | field .result.signIn.passes)"
check C04 "no credentials is refused"                       "401"    "$(code $G/v1/state)"
check C05 "a wrong server key cannot buy a pass"            "401"    "$(code -X POST $G/v1/passes -H 'Authorization: Bearer wrong' -H "$J" -d '{"userId":"user-1"}')"
check C06 "a browser cannot buy a pass (Origin present)"    "403"    "$(code -X POST $G/v1/passes -H "Authorization: Bearer $KEY" -H "Origin: $G" -H "$J" -d '{"userId":"user-1"}')"
check C07 "a pass needs a user id"                          "400"    "$(code -X POST $G/v1/passes -H "Authorization: Bearer $KEY" -H "$J" -d '{}')"
PASS=$(curl -s -X POST $G/v1/passes -H "Authorization: Bearer $KEY" -H "$J" -d '{"userId":"user-1","name":"Uma Example"}')
TOKEN=$(printf '%s' "$PASS" | field .result.token); URL=$(printf '%s' "$PASS" | field .result.url)
check C08 "the server key buys a pass"                      "true"   "$(printf '%s' "$PASS" | field .ok)"
check C09 "the one-time address has the documented shape"   "$G/auth/<32 hex>" "$(printf '%s' "$URL" | sed -E 's#/auth/[a-f0-9]{32}$#/auth/<32 hex>#')"
check C10 "the pass's bearer token signs in"                "200"    "$(code $G/v1/state -H "Authorization: Bearer $TOKEN")"
curl -s -D "$HDR" -o /dev/null -c "$JAR" "$URL"
check C11 "the one-time address redirects"                  "HTTP/1.1 302 Found" "$(head -1 "$HDR" | tr -d '\r')"
check C12 "it redirects to the GUI"                         "/"      "$(grep -i '^location:' "$HDR" | tr -d '\r' | cut -d' ' -f2)"
check C13 "the session cookie has the documented attributes" "tacet_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800" \
          "$(grep -i '^set-cookie:' "$HDR" | tr -d '\r' | sed -E 's/^[^:]+: //; s/tacet_session=[^;]+/tacet_session=<token>/')"
check C14 "the one-time address works once"                 "403"    "$(code "$URL")"
check C15 "the cookie signs in for a read"                  "200"    "$(code -b "$JAR" $G/v1/state)"
check C16 "the cookie is refused for a write with no Origin" "403"   "$(code -b "$JAR" -X POST $G/v1/chat/messages -H "$J" -d '{"text":"hi"}')"
check C17 "the cookie is refused from another site"         "403"    "$(code -b "$JAR" $G/v1/state -H 'Origin: https://other.example')"
check C18 "the cookie works for a write from the gateway's own origin" "200" "$(code -b "$JAR" -X POST $G/v1/chat/messages -H "Origin: $G" -H "$J" -d '{"text":"hello from the test run"}')"
check C19 "junk in place of a token is refused"             "401"    "$(code $G/v1/state -H 'Authorization: Bearer not.a.token')"

# --- what must not be reachable from the public listener
check C20 "shutdown is refused"                             "403"    "$(code -X POST $G/v1/shutdown -H "Authorization: Bearer $TOKEN" -d '{}')"
check C21 "shutdown with a trailing slash is refused"       "403"    "$(code -X POST $G/v1/shutdown/ -H "Authorization: Bearer $TOKEN" -d '{}')"
check C22 "shutdown with a doubled slash is refused"        "403"    "$(code --path-as-is -X POST $G/v1//shutdown -H "Authorization: Bearer $TOKEN" -d '{}')"
check C23 "the local sign-in link route is refused"         "403"    "$(code -X POST $G/v1/login-link -H "Authorization: Bearer $TOKEN" -d '{}')"
check C24 "the agents' callback route is not there"         "404"    "$(code -X POST $G/internal/tool -H "Authorization: Bearer $TOKEN" -d '{}')"
check C25 "an unexpected Host is refused"                   "403"    "$(code $G/v1/state -H 'Host: evil.example' -H "Authorization: Bearer $TOKEN")"
check C26 "health still answers under any Host"             "200"    "$(code $G/healthz -H 'Host: 10.0.0.7')"
check C27 "an address starting // is refused"               "400"    "$(code --path-as-is "$G//x/v1/state" -H "Authorization: Bearer $TOKEN")"
RAW=$( { exec 3<>/dev/tcp/127.0.0.1/4747 && printf 'GET /\\x/v1/state HTTP/1.1\r\nHost: 127.0.0.1:4747\r\nAuthorization: Bearer %s\r\nConnection: close\r\n\r\n' "$TOKEN" >&3 && head -1 <&3 | tr -d '\r'; } 2>/dev/null )
check C28 "an address with a backslash is refused"          "HTTP/1.1 400 Bad Request" "$RAW"
STATE="$LAB/project/.tacet/local/gateway.json"
LOCAL_TOKEN=$(field .token < "$STATE"); LOCAL_URL=$(field .url < "$STATE"); GW_PID=$(field .pid < "$STATE")
check C29 "the local token is refused on the public listener" "401"  "$(code $G/v1/state -H "Authorization: Bearer $LOCAL_TOKEN")"
check C30 "the local token works on the loopback listener"  "200"    "$(code $LOCAL_URL/v1/state -H "Authorization: Bearer $LOCAL_TOKEN")"
info  C31 "KNOWN GAP: an address with .. is served as the shortened path (200 today; 400 would mean it was fixed)" "$(code --path-as-is "$G/v1/../v1/state" -H "Authorization: Bearer $TOKEN")"

# --- company standards
RULES=$(curl -s $G/v1/state -H "Authorization: Bearer $TOKEN" | field '.result.rules.map(r=>r.id+":"+(r.source??"none")).join(",")')
check C32 "the company rule is listed as the company's"     "company-1:company" "$(printf '%s' "$RULES" | tr ',' '\n' | grep '^company-1:')"
check C33 "the company rule cannot be removed"              "403"    "$(code -X DELETE $G/v1/rules/company-1 -H "Authorization: Bearer $TOKEN")"
check C34 "and the refusal says why"                        "this rule is set by the company and cannot be removed here" "$(curl -s -X DELETE $G/v1/rules/company-1 -H "Authorization: Bearer $TOKEN" | field .error)"
LIST=$(TACET_SESSION_SECRET="$(cat "$LAB/secrets/session-secret")" COMPANY_DB_KEY=lab-shared-key tacet mcp list --server-config "$LAB/server.json" 2>&1)
check C35 "company-db (one shared key) is ready"            "company-db gateway company ready to start" "$(printf '%s\n' "$LIST" | grep '^company-db ' | sed -E 's/ +/ /g' | cut -d' ' -f1-6)"
check C36 "jira (personal key, not supplied) is unavailable" "jira gateway company unavailable: JIRA_TOKEN is not set" "$(printf '%s\n' "$LIST" | grep '^jira ' | sed -E 's/ +/ /g' | cut -d' ' -f1-8)"
check C37 "the project's server still needs approval"       "project-tool gateway project needs approval" "$(printf '%s\n' "$LIST" | grep '^project-tool ' | sed -E 's/ +/ /g' | cut -d' ' -f1-5)"
check C38 "the listing names jira's personal secret"        "1"      "$(printf '%s\n' "$LIST" | grep -c 'personal secrets JIRA_TOKEN')"
MT=$(TACET_SESSION_SECRET="$(cat "$LAB/secrets/session-secret")" COMPANY_DB_KEY=lab-shared-key tacet mcp test company-db --server-config "$LAB/server.json" 2>&1)
check C39 "company-db starts and offers its tools"          "company-db is working: 2 tools." "$(printf '%s\n' "$MT" | grep 'is working')"

# --- who did what
EV=$( (timeout 4 curl -s -N "$G/v1/events?after=0" -H "Authorization: Bearer $TOKEN" || true) | grep '^data:' | sed 's/^data: *//' )
ev() { printf '%s\n' "$EV" | node -e 'const L=require("fs").readFileSync(0,"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l));console.log(String(('"$1"')(L)))'; }
check C40 "buying a pass is recorded with the person"       "true"   "$(ev 'L=>L.some(e=>e.type==="session.started"&&e.method==="pass"&&e.actor&&e.actor.userId==="user-1"&&e.actor.name==="Uma Example")')"
check C41 "a person's chat message names them"              "true"   "$(ev 'L=>L.some(e=>e.type==="chat.message"&&e.from==="human"&&e.actor&&e.actor.userId==="user-1")')"
check C42 "the conductor's own messages name nobody"        "true"   "$(ev 'L=>L.filter(e=>e.type==="chat.message"&&e.from==="conductor").every(e=>!("actor" in e))')"

# --- the GUI, the commands on this machine, and secrets
check C43 "the GUI page is served"                          "200 text/html; charset=utf-8" "$(curl -s -o /dev/null -w '%{http_code} %{content_type}' -b "$JAR" $G/)"
check C44 "the GUI may not be framed by another site"       "1"      "$(curl -s -D - -o /dev/null $G/ | grep -i '^content-security-policy:' | grep -c "frame-ancestors 'none'")"
check C45 "tacet status finds the hosted gateway"           "1"      "$(tacet status 2>&1 | grep -c '^Running at http://127.0.0.1:')"
check C46 "tacet open names the public address"             "Tacet is hosted at $G. Sign in there; no local sign-in link is made." "$(tacet open 2>&1 | tail -1)"
check C47 "the session secret is not in the gateway's log"  "0"      "$(grep -c -F -f "$LAB/secrets/session-secret" "$LAB/logs/gateway.log")"
check C48 "the server key is not in the gateway's log"      "0"      "$(grep -c -F -f "$LAB/secrets/server-key" "$LAB/logs/gateway.log")"
info  C49 "KNOWN GAP: the session secret is readable from the gateway's starting environment (1 today)" "$(tr '\0' '\n' < /proc/$GW_PID/environ | grep -c '^TACET_SESSION_SECRET=')"

rm -f "$JAR" "$HDR"
echo; echo "group C: $FAILS differ"
EOF
chmod +x "$LAB/gateway-tests.sh"
"$LAB/gateway-tests.sh" | tee "$LAB/logs/gateway-tests.log"
```

**Expected (Seen):** every `C01` to `C48` line says `pass`, the last line says `group C: 0 differ`, and the two `info` lines read `-> [200]` for C31 and `-> [1]` for C49.

About the two known gaps:

- **C31.** Tacet serves `/v1/../v1/state` as `/v1/state`. A proxy in front that filters on the address as written would see something else. Tacet's own checks are not bypassed. It is written down as an open item.
- **C49.** Agents run as the same user as the gateway, so they can read the session secret from the gateway's starting environment. This is a stated limit of running everything on one machine, not something a setting can fix.

The runner leaves two harmless traces: chat messages in the lab project's history, and one open approval card for `project-tool`.

## Group D: owners

Checks that a gateway limited to named people refuses everyone else. This restarts the gateway.

```bash
. ~/tacet-lab/env.sh
"$LAB/stop-gateway.sh"
LAB_OWNERS=user-1 node "$LAB/write-settings.mjs"
"$LAB/start-gateway.sh"
K=$(cat "$LAB/secrets/server-key")
echo "D1: $(curl -s -X POST $GATEWAY/v1/passes -H "Authorization: Bearer $K" -H 'Content-Type: application/json' -d '{"userId":"user-2"}')"
T=$(curl -s -X POST $GATEWAY/v1/passes -H "Authorization: Bearer $K" -H 'Content-Type: application/json' -d '{"userId":"user-1"}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.token')
echo "D2: $(curl -s -o /dev/null -w '%{http_code}' $GATEWAY/v1/state -H "Authorization: Bearer $T")"; unset T K
# restore
"$LAB/stop-gateway.sh" && node "$LAB/write-settings.mjs" && "$LAB/start-gateway.sh"
```

| ID | Test | Expected | Mark |
|---|---|---|---|
| D1 | A pass for someone who is not an owner | `{"ok":false,"error":"this user is not an owner of this gateway"}` | Seen |
| D2 | A pass for the owner signs in | `200` | Seen |

## Group E: what a repository can and cannot do

These check that the project's own files cannot loosen the company's settings or the gateway's exposure. Each step restores the default state.

**E1 and E2: the "company only" setting.** No restart needed; the listing reads the settings file directly.

```bash
. ~/tacet-lab/env.sh
node "$LAB/write-settings.mjs" company-only
TACET_SESSION_SECRET="$(cat "$LAB/secrets/session-secret")" COMPANY_DB_KEY=lab-shared-key tacet mcp list --server-config "$LAB/server.json"
node "$LAB/write-settings.mjs"       # restore
```

**E3 and E4: a rules file that claims to be the company's.**

```bash
"$LAB/stop-gateway.sh"
cat > "$LAB/project/.tacet/rules.json" <<'EOF'
{ "rules": [ { "id": "abc123", "text": "A project rule pretending to be the company's", "scope": "all", "kind": "instruction", "source": "company", "createdAt": "2026-11-25T00:00:00.000Z" } ] }
EOF
"$LAB/start-gateway.sh"
K=$(cat "$LAB/secrets/server-key")
T=$(curl -s -X POST $GATEWAY/v1/passes -H "Authorization: Bearer $K" -H 'Content-Type: application/json' -d '{"userId":"user-1"}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.token')
echo "E3: $(curl -s $GATEWAY/v1/state -H "Authorization: Bearer $T" | node -pe 'JSON.stringify(JSON.parse(require("fs").readFileSync(0,"utf8")).result.rules.map(r=>[r.id,r.source??null]))')"
echo "E4: $(curl -s -X DELETE $GATEWAY/v1/rules/abc123 -H "Authorization: Bearer $T")"; unset T K
```

**E5 and E6: the port cannot be moved from outside the settings file.**

```bash
"$LAB/stop-gateway.sh"
( . "$LAB/env.sh"; export TACET_SESSION_SECRET="$(cat "$LAB/secrets/session-secret")" COMPANY_DB_KEY=lab-shared-key
  cd "$TACET_HOME" && nohup npx tsx src/cli.ts serve --server-config "$LAB/server.json" --cwd "$LAB/project" \
    --conductor mock --worker mock --port 4999 > "$LAB/logs/gateway-port.log" 2>&1 & )
for i in $(seq 60); do curl -sf $GATEWAY/healthz > /dev/null && break; sleep 0.5; done
echo "E5: $(grep -c -- '--port is ignored in hosted mode' "$LAB/logs/gateway-port.log")"
echo "E6: 4747 -> $(curl -s -o /dev/null -w '%{http_code}' $GATEWAY/healthz)   4999 -> $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4999/healthz)"
"$LAB/stop-gateway.sh"
```

**E7 and E8: broken settings stop the start.** Run while the gateway is stopped.

```bash
( . "$LAB/env.sh"; cd "$TACET_HOME" && npx tsx src/cli.ts serve --server-config "$LAB/no-such-file.json" --cwd "$LAB/project" --conductor mock --worker mock; echo "E7 exit: $?" ) 2>&1 | grep -v -i 'ExperimentalWarning\|trace-warnings'
echo "E8: $(test -f "$LAB/project/.tacet/local/gateway.json" && echo 'record left behind' || echo 'no record')"
"$LAB/start-gateway.sh"              # restore
```

| ID | Test | Expected | Mark |
|---|---|---|---|
| E1 | Under `company-only`, the project's server | `project-tool  gateway  project  unavailable: this deployment only runs MCP servers the company set up` | Seen |
| E2 | Under `company-only`, the company's servers | `company-db` still `ready to start`; `jira` still `unavailable: JIRA_TOKEN is not set` | Seen |
| E3 | A rule in the project's file that says `"source": "company"` | `[["company-1","company"],["abc123",null]]`: the claim is dropped | Seen |
| E4 | Removing that rule | `{"ok":true,"result":{}}`: it is an ordinary rule | Seen |
| E5 | `--port 4999` beside a settings file | `1`: the notice was printed | Seen |
| E6 | Where the gateway listens | `4747 -> 200   4999 -> 000` | Seen |
| E7 | A settings file that does not exist | `tacet: could not use server settings <the file>:`, then `the file cannot be read (ENOENT)`, then `E7 exit: 1` | Seen |
| E8 | After that failed start | `no record` | Seen |

## Group F: tokens from the emulator's Cognito

Needs step 7C of the setup spec to have worked: `~/tacet-lab/cognito.json` exists and the gateway was restarted after `write-settings.mjs` reported "with the emulator's Cognito". If 7C failed, mark this whole group **not run** and give the reason from the setup report.

**Every expectation in this group is Unseen.** This is the first time a token made outside Tacet's own tests meets Tacet's sign-in.

```bash
. ~/tacet-lab/env.sh
echo "F1: $(curl -s $GATEWAY/v1/meta | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.signIn.tokens')"
M=$("$LAB/id-token.sh" lab-member); O=$("$LAB/id-token.sh" lab-outsider)
echo "F2: $(curl -s -o /dev/null -w '%{http_code}' $GATEWAY/v1/state -H "Authorization: Bearer $M")"
echo "F3: $(curl -s -w ' %{http_code}' $GATEWAY/v1/state -H "Authorization: Bearer $O")"
echo "F4: $(curl -s -o /dev/null -w '%{http_code}' $GATEWAY/v1/state -H "Authorization: Bearer ${M}x")"
echo "F5: $(curl -s -o /dev/null -w '%{http_code}' -X POST $GATEWAY/v1/chat/messages -H "Authorization: Bearer $M" -H 'Content-Type: application/json' -d '{"text":"hello from a Cognito user"}')"
sleep 1
echo "F6: $( (timeout 4 curl -s -N "$GATEWAY/v1/events?after=0" -H "Authorization: Bearer $M" || true) | grep '^data:' | sed 's/^data: *//' | node -e 'const L=require("fs").readFileSync(0,"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l));const e=L.filter(e=>e.type==="chat.message"&&e.text==="hello from a Cognito user").pop();console.log(e&&e.actor?"actor has a user id of length "+String(e.actor.userId).length:"no actor")')"
unset M O
```

| ID | Test | Expected |
|---|---|---|
| F1 | Meta says site tokens are on | `true` |
| F2 | The group member's token signs in | `200` |
| F3 | The other user's token is recognised but refused | `{"ok":false,"error":"not allowed to use this Tacet"} 403` |
| F4 | The member's token with one character added | `401` |
| F5 | The member can send a chat message with a bearer token | `200` |
| F6 | That message is recorded against the Cognito user | `actor has a user id of length 36` (a Cognito user id is a UUID; another length is worth noting but not a failure) |

If F2 gives `401`, the gateway did not accept the token. Find out which part differs, without changing Tacet, and report it:

1. Is the issuer exactly the one in the token? Compare `cognito.json` with the `iss` printed in setup step 7C.
2. Can the gateway fetch the emulator's keys? `curl -s --cacert ~/.aws/emulator/9297/ca.pem "$(node -pe 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).issuer' "$LAB/cognito.json")/.well-known/openid-configuration"` should print a JSON document whose `issuer` equals the one in `cognito.json` and which names a `jwks_uri`. Record what it prints.
3. Was the gateway started after the emulator, so that `NODE_EXTRA_CA_CERTS` pointed at the current `ca.pem`? Restart it and try once more.

Then run the project's own check of the same thing, in a shell with `emulator-env.sh` sourced:

```bash
. ~/tacet-lab/env.sh && . "$LAB/emulator-env.sh" && cd "$TACET_HOME"
TACET_AWS_EMULATOR=1 npm run test:cloud 2>&1 | tee "$LAB/logs/test-cloud.log" | tail -25
```

| ID | Test | Expected |
|---|---|---|
| F7 | `TACET_AWS_EMULATOR=1 npm run test:cloud` | `# pass 2`, `# fail 0` |

F7 creates its own user pool and deletes it afterwards. If it fails, its message says what differed (for example the expected and actual issuer); copy that message into the report. It never prints a token.

## Group G: in a browser (only if you can drive one)

Skip this group, and say so, if you have no browser you can control on this machine.

1. Get a one-time address: `curl -s -X POST $GATEWAY/v1/passes -H "Authorization: Bearer $(cat "$LAB/secrets/server-key")" -H 'Content-Type: application/json' -d '{"userId":"user-1","name":"Uma Example"}' | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.url'`
2. Open that address in the browser within 60 seconds.

| ID | Test | Expected | Mark |
|---|---|---|---|
| G1 | The address redirects to `http://127.0.0.1:4747/` and the Tacet page loads | A chat view with a side panel, no "signed out" message | Unseen |
| G2 | Type "hello" and send it | The message appears; the mock conductor answers within a few seconds | Unseen |
| G3 | Open the Rules page (type `/rules`) | The company rule is shown with "set by the company" and no Remove button | Unseen |
| G4 | The approval card for `project-tool` | Visible, with Allow and Not now. Do not answer it. | Unseen |
| G5 | Open the same one-time address again | "This sign-in link has expired or was already used." | Seen with `curl` |

## What this spec does not test

Say in your report that these remain untested; do not try to cover them.

- **Redirect sign-in.** The emulator's sign-in pages are reported incomplete, and there is no real sign-in service here.
- **An event stream closing when its sign-in expires.** The shortest sign-in the lab can make lasts an hour. The automated tests cover it.
- **Workers in containers, cloud storage, and the GUI under a path or embedded in another site.** Not built yet.
- **Real coding agents.** The lab uses the mock agent.
- **Windows and macOS.**

## Leave the machine tidy

```bash
. ~/tacet-lab/env.sh
"$LAB/stop-gateway.sh"
rm -f "$LAB/project/.tacet/rules.json"
node "$LAB/write-settings.mjs"
cd "$TACET_HOME" && git status --short      # must print nothing
```

Leave the emulator running unless the owner asked otherwise, and say which you did.

## Report back

Write `~/tacet-lab/test-report.md` and give the same text as your final answer.

1. **Summary:** one paragraph. How many tests passed, differed and were not run; the one or two findings that matter most.
2. **Environment:** Tacet's commit and branch, Node version, the three lines of `aws-emulator -v`, the date.
3. **Results table:** one row per test ID (A1 to G5) with pass, differs or not run, and for anything but pass, the actual result or the reason.
4. **Findings:** for each test that differed, what you saw, the exact command, and anything you learned while looking into it. Keep observation and guess apart: say "the gateway answered 401" separately from "I think the certificate was not trusted".
5. **The emulator's Cognito:** did sign-in with its tokens work (F2, F3, F7)? If not, what exactly differed. This is the question the owner most needs answered.
6. **Known gaps confirmed:** C31 and C49, with what you saw.
7. **Not tested:** the list above, plus anything you skipped.

Attach or quote `gateway-tests.log`. Do not include the session secret, the server key or any token; quoting an issuer address, a pool id or an app id is fine.
