# Spec 2: Tests to run on the Linux machine

Written 2026-11-25 for an agent working on the owner's spare Linux machine. It assumes the machine was set up by following `2026-11-25-linux-machine-setup.md` in this folder: read that first, including its rules, which apply here unchanged.

## What this is for

Tacet's new hosted mode was built and reviewed, and its automated tests pass. Three things have still never been tried by anyone:

- anything against AWS Emulator, the local mock of AWS;
- sign-in with tokens from a sign-in service that Tacet's own tests did not make (here, the emulator's Cognito);
- the whole thing on a machine other than the one it was built on.

Groups A to G cover those. Groups H to J go further than single requests: one piece of work from a chat message to a finished file with a restart in the middle (H), two people signed in at once (I), and the gateway behind an HTTPS address (J). The author has run H, I and J; they are here to be repeated on a second machine.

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
- **Restore the default state after each group that changes it** (groups D, E, F and J say how; group H's runner does it itself).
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
| A2 | `npm test` | `# fail 0` and `# cancelled 0`. The author saw `# tests 709`, `# pass 708`, `# skipped 1`, with the GUI built as the setup spec leaves it. The run takes about three minutes. A later commit may have more tests; what matters is zero failures. | Seen |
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

## Group H: a full work cycle

One piece of work from start to finish through the hosted gateway: a chat message starts a worker, the worker asks permission, a second person answers, the worker writes a file, the file is read back, the gateway restarts in the middle, and a second worker is stopped part-way. The mock agent stands in for a real coding agent. It does what a chat message tells it to: `[mock:start-worker <task>]` makes the conductor start a worker, and `[mock:write-notes]` makes that worker really write `notes.md` once it is allowed to. The setup spec's section 4 checks that the checkout has these; if it printed `0` there, record this group as not run.

The gateway is started with `--trust ask` for this group, so that a worker's request to edit a file becomes a card a person must answer. With the default setting Tacet allows such an edit by itself.

Write the runner, then run it. It takes about a minute, restarts the gateway three times, and puts the default gateway back at the end.

```bash
. ~/tacet-lab/env.sh
cat > "$LAB/work-cycle.sh" <<'EOF'
#!/usr/bin/env bash
# Group H: one full work cycle through the hosted gateway with the mock agent, a restart in the middle, and a stop.
# Prints: <ID> <pass|DIFFERS|info> <what> [expected -> actual]. Restarts the gateway with --trust ask, and with the defaults at the end.
set -uo pipefail
. "$HOME/tacet-lab/env.sh"
G="$GATEWAY"; KEY=$(cat "$LAB/secrets/server-key"); J='Content-Type: application/json'; FAILS=0; STAMP=$(date +%s)
code()  { curl -s -o /dev/null -w '%{http_code}' "$@"; }
# Evaluates an expression over the JSON on standard input, which it calls r.
pick()  { node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(String('"$1"'))' 2>/dev/null; }
check() { if [ "$3" = "$4" ]; then echo "$1 pass     $2"; else echo "$1 DIFFERS  $2  expected [$3] -> actual [$4]"; FAILS=$((FAILS+1)); fi; }
info()  { echo "$1 info     $2  -> [$3]"; }
tok()   { curl -s -X POST $G/v1/passes -H "Authorization: Bearer $KEY" -H "$J" -d "{\"userId\":\"$1\",\"name\":\"$2\"}" | pick r.result.token; }
# Every event so far, one JSON object per line. The stream says "ready" once it has replayed the history.
events() { curl -s -N --max-time 10 "$G/v1/events?after=0" -H "Authorization: Bearer $T1" | sed '/^event: ready/q' | grep '^data:' | sed 's/^data: *//'; }
# Runs a function body over the list of events, which it calls L. W and W2 are the two workers' ids.
ask()   { events | W="${W:-}" W2="${W2:-}" node -e 'const L=require("fs").readFileSync(0,"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l)).filter(e=>e.type);const W=process.env.W,W2=process.env.W2;console.log(String((()=>{'"$1"'})()))'; }
# Waits up to 30 seconds for ask "$1" to print something other than an empty line, "undefined" or "false".
until_() { local out; for i in $(seq 60); do out=$(ask "$1"); case "$out" in ""|undefined|false) sleep 0.5;; *) echo "$out"; return 0;; esac; done; echo "timed-out"; return 1; }

"$LAB/stop-gateway.sh" > /dev/null 2>&1; "$LAB/start-gateway.sh" --trust ask > /dev/null || { echo "the gateway did not start"; exit 1; }
T1=$(tok user-1 "Uma Example"); T2=$(tok user-2 "Omar Example")
A1=(-H "Authorization: Bearer $T1"); A2=(-H "Authorization: Bearer $T2")
TASK="LAB-$STAMP"

# --- a chat message starts a worker
check H01 "the first person's chat message is accepted"      "200" "$(code -X POST $G/v1/chat/messages "${A1[@]}" -H "$J" -d "{\"text\":\"[mock:start-worker $TASK] Write the notes. [mock:write-notes]\"}")"
W=$(until_ 'const e=L.filter(e=>e.type==="worker.started"&&e.worker.taskId==="'$TASK'").pop();return e&&e.worker.id'); export W
check H02 "the conductor started a worker for the task"      "started" "$([ "$W" != timed-out ] && echo started || echo "$W")"
check H03 "the worker runs the mock agent in its own folder" "mock true" "$(curl -s $G/v1/workers/$W "${A2[@]}" | pick 'r.result.worker.agent+" "+r.result.worker.cwd.includes("/.tacet/local/worktrees/")')"

# --- the worker asks permission; the second person answers
CARD=$(until_ 'const e=L.filter(e=>e.type==="card.raised"&&e.card.kind==="permission"&&e.card.workerId===W).pop();return e&&e.card.id')
check H04 "the worker's permission request is a card"        "raised" "$([ "$CARD" != timed-out ] && echo raised || echo "$CARD")"
check H05 "the card offers the three answers"                "allow,always,reject" "$(ask 'return L.filter(e=>e.type==="card.raised"&&e.card.id==="'$CARD'").pop().card.options.map(o=>o.id).join(",")')"
check H06 "nothing is written before the answer"             "0" "$(curl -s $G/v1/workers/$W/files "${A2[@]}" | pick r.result.files.length)"
check H07 "the second person answers the card"               "200" "$(code -X POST $G/v1/cards/$CARD/answer "${A2[@]}" -H "$J" -d '{"optionId":"allow"}')"
check H08 "the answer is recorded against the second person" "answered user-2" "$(until_ 'const e=L.filter(e=>e.type==="card.resolved"&&e.card.id==="'$CARD'").pop();return e&&(e.card.status+" "+(e.actor&&e.actor.userId))')"
check H09 "the card cannot be answered twice"                "400" "$(code -X POST $G/v1/cards/$CARD/answer "${A1[@]}" -H "$J" -d '{"optionId":"reject"}')"

# --- the worker finishes; its file can be read
check H10 "the worker's turn ends"                           "idle" "$(until_ 'const e=L.filter(e=>e.type==="worker.turn_ended"&&e.worker.id===W).pop();return e&&e.worker.state')"
check H11 "the worker reported"                              "done" "$(curl -s $G/v1/workers/$W "${A1[@]}" | pick r.result.worker.lastReport.status)"
FILES=$(curl -s $G/v1/workers/$W/files "${A1[@]}")
check H12 "the worker's file is listed as created"           "notes.md created" "$(printf '%s' "$FILES" | pick 'r.result.files.map(f=>f.path+" "+f.change).join(",")')"
FID=$(printf '%s' "$FILES" | pick 'r.result.files.find(f=>f.path==="notes.md").id')
check H13 "the file's content can be read"                   "# Notes||Written by the mock agent.|" "$(curl -s $G/v1/workers/$W/files/$FID "${A1[@]}" | tr '\n' '|')"
check H14 "the file's diff can be read"                      "true" "$(curl -s $G/v1/workers/$W/files/$FID/diff "${A1[@]}" | pick 'r.result.diff.includes("+Written by the mock agent.")')"
check H15 "the file is served so a page cannot run it"       "1" "$(curl -s -D - -o /dev/null $G/v1/workers/$W/files/$FID "${A1[@]}" | grep -i '^content-security-policy:' | grep -c "default-src 'none'")"
check H16 "the work is on its own branch"                    "1" "$(git -C "$LAB/project" branch --list "tacet/*-$W" | wc -l | tr -d ' ')"
check H17 "the project's own folder is untouched"            "absent" "$([ -e "$LAB/project/notes.md" ] && echo present || echo absent)"

# --- a second turn, refused this time
check H18 "the first person sends the worker a message"      "200" "$(code -X POST $G/v1/workers/$W/messages "${A1[@]}" -H "$J" -d '{"text":"One more thing."}')"
check H19 "the message is recorded against the first person" "One more thing. user-1" "$(until_ 'const e=L.filter(e=>e.type==="worker.message"&&e.workerId===W).pop();return e&&(e.text+" "+(e.actor&&e.actor.userId))')"
CARD2=$(until_ 'const e=L.filter(e=>e.type==="card.raised"&&e.card.kind==="permission"&&e.card.workerId===W&&e.card.id!=="'$CARD'").pop();return e&&e.card.id')
check H20 "the first person refuses the second request"      "200" "$(code -X POST $G/v1/cards/$CARD2/answer "${A1[@]}" -H "$J" -d '{"optionId":"reject"}')"
for i in $(seq 40); do R=$(curl -s $G/v1/workers/$W "${A1[@]}" | pick 'r.result.worker.state+" "+r.result.worker.turns+" "+String(r.result.recentOutput).includes("The write was not permitted")'); [ "$R" = "idle 2 true" ] && break; sleep 0.5; done
check H21 "the worker carries on and says it was refused"    "idle 2 true" "$R"

# --- a restart in the middle
"$LAB/stop-gateway.sh" > /dev/null 2>&1; "$LAB/start-gateway.sh" --trust ask > /dev/null
check H22 "a sign-in from before the restart still works"    "200" "$(code $G/v1/state "${A1[@]}")"
check H23 "the worker is still there after the restart"      "idle 2" "$(curl -s $G/v1/workers/$W "${A1[@]}" | pick 'r.result.worker.state+" "+r.result.worker.turns')"
check H24 "its file can still be read"                       "# Notes||Written by the mock agent.|" "$(curl -s $G/v1/workers/$W/files/$FID "${A1[@]}" | tr '\n' '|')"
check H25 "the restart is recorded with the worker counted"  "true" "$(ask 'const e=L.filter(e=>e.type==="gateway.restarted").pop();return !!e&&e.workers>=1')"
code -X POST $G/v1/workers/$W/messages "${A1[@]}" -H "$J" -d '{"text":"Are you still there?"}' > /dev/null
info  H26 "MOCK LIMIT: the mock agent cannot resume a session, so a message after a restart ends the worker" "$(until_ 'const e=L.filter(e=>e.type==="worker.ended"&&e.worker.id===W).pop();return e&&(e.worker.state+": "+e.worker.error)')"

# --- a second worker, stopped part-way by the second person
TASK2="LAB-$STAMP-B"
code -X POST $G/v1/chat/messages "${A1[@]}" -H "$J" -d "{\"text\":\"[mock:start-worker $TASK2] Write more notes. [mock:write-notes]\"}" > /dev/null
W2=$(until_ 'const e=L.filter(e=>e.type==="worker.started"&&e.worker.taskId==="'$TASK2'").pop();return e&&e.worker.id'); export W2
until_ 'const e=L.filter(e=>e.type==="card.raised"&&e.card.kind==="permission"&&e.card.workerId===W2).pop();return e&&e.card.id' > /dev/null
check H27 "the second person stops a worker that is waiting" "200" "$(code -X POST $G/v1/workers/$W2/stop "${A2[@]}" -H "$J" -d '{"now":true}')"
check H28 "the stop is recorded against the second person"   "true user-2" "$(until_ 'const e=L.filter(e=>e.type==="worker.stop_requested"&&e.workerId===W2).pop();return e&&(e.now+" "+(e.actor&&e.actor.userId))')"
check H29 "the worker ends as stopped"                       "stopped" "$(until_ 'const e=L.filter(e=>e.type==="worker.ended"&&e.worker.id===W2).pop();return e&&e.worker.state')"
check H30 "it wrote nothing"                                 "0" "$(curl -s $G/v1/workers/$W2/files "${A1[@]}" | pick r.result.files.length)"

# --- back to the default gateway
"$LAB/stop-gateway.sh" > /dev/null 2>&1; "$LAB/start-gateway.sh" > /dev/null || echo "the default gateway did not start again"
echo; echo "group H: $FAILS differ"
EOF
chmod +x "$LAB/work-cycle.sh"
"$LAB/work-cycle.sh" 2>&1 | tee "$LAB/logs/work-cycle.log"
```

**Expected (Seen):** every line from `H01` to `H30` says `pass`, except `H26`, which is an `info` line reading `-> [failed: could not be resumed after a restart (mock cannot resume an earlier session)]`. The last line says `group H: 0 differ`.

What the lines show, in plain terms:

- **H01 to H03.** A signed-in person's chat message reaches the conductor, and the conductor starts a worker in a folder and branch of its own.
- **H04 to H09.** The worker's request to write a file waits as a card. Nothing is written until someone answers. Either signed-in person can answer, the answer is recorded against whoever gave it, and a card takes one answer only.
- **H10 to H17.** The worker finishes and reports. Its file can be listed, read and compared through the gateway, and it lives on the worker's branch, not in the project's own folder.
- **H18 to H21.** A second message starts a second turn. This time the request is refused, and the worker carries on without writing.
- **H22 to H25.** After a restart, people stay signed in, the worker is still listed, and its file can still be read.
- **H27 to H30.** A worker that is waiting for an answer can be stopped, and the stop is recorded against the person who asked.

About H26: a real coding agent picks its session up again after a restart. The mock agent cannot, so the first message to a worker after a restart ends that worker as `failed`, with the reason in its record. This is a limit of the mock, not of Tacet, and it means **resuming a worker's conversation after a restart is not tested here**.

If a line says `timed-out`, the event it waited for did not arrive within 30 seconds. Look at the end of `$LAB/logs/gateway.log` and quote what you find (check first that it holds no secret).

The runner leaves two workers in the lab project's history (one failed, one stopped), their two folders under `project/.tacet/local/worktrees/`, and their two branches. They are harmless. Run the group twice and there will be four.

## Group I: two people at once

Needs the gateway running with the default settings, which is how group H leaves it. Checks that two signed-in people share one gateway and that each one's actions are recorded against the right person.

```bash
. ~/tacet-lab/env.sh
G="$GATEWAY"; K=$(cat "$LAB/secrets/server-key"); J='Content-Type: application/json'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
tok()  { curl -s -X POST $G/v1/passes -H "Authorization: Bearer $K" -H "$J" -d "{\"userId\":\"$1\",\"name\":\"$2\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.token'; }
T1=$(tok user-1 "Uma Example"); T2=$(tok user-2 "Omar Example")
STAMP=$(date +%s)
echo "I1: $(code $G/v1/state -H "Authorization: Bearer $T1") $(code $G/v1/state -H "Authorization: Bearer $T2")"
code -X POST $G/v1/chat/messages -H "Authorization: Bearer $T1" -H "$J" -d "{\"text\":\"first person $STAMP\"}" > /dev/null
code -X POST $G/v1/chat/messages -H "Authorization: Bearer $T2" -H "$J" -d "{\"text\":\"second person $STAMP\"}" > /dev/null
sleep 2
events() { (timeout 4 curl -s -N "$G/v1/events?after=0" -H "Authorization: Bearer $1" || true) | grep '^data:' | sed 's/^data: *//'; }
ask() { printf '%s\n' "$1" | STAMP=$STAMP node -e 'const L=require("fs").readFileSync(0,"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l));const S=process.env.STAMP;console.log(String(('"$2"')(L,S)))'; }
E1=$(events "$T1"); E2=$(events "$T2")
echo "I2: $(ask "$E1" '(L,S)=>JSON.stringify((L.find(e=>e.type==="chat.message"&&e.text==="first person "+S)||{}).actor)')"
echo "I3: $(ask "$E1" '(L,S)=>JSON.stringify((L.find(e=>e.type==="chat.message"&&e.text==="second person "+S)||{}).actor)')"
echo "I4: $(ask "$E1" '(L,S)=>L.filter(e=>e.type==="chat.message"&&e.from==="human"&&e.text.endsWith(S)).length') $(ask "$E2" '(L,S)=>L.filter(e=>e.type==="chat.message"&&e.from==="human"&&e.text.endsWith(S)).length')"
echo "I5: $(ask "$E1" 'L=>["user-1","user-2"].every(u=>L.some(e=>e.type==="session.started"&&e.actor.userId===u))')"
D=$(mktemp -d); for i in $(seq 10); do code $G/v1/state -H "Authorization: Bearer $T1" > $D/a$i & code $G/v1/state -H "Authorization: Bearer $T2" > $D/b$i & done; wait
echo "I6: $(cat $D/* | grep -o 200 | wc -l) of 20"; rm -rf $D; unset T1 T2 K
```

| ID | Test | Expected | Mark |
|---|---|---|---|
| I1 | Both people are signed in at once | `200 200` | Seen |
| I2 | The first person's message is recorded against them | `{"userId":"user-1","name":"Uma Example"}` | Seen |
| I3 | The second person's message is recorded against them | `{"userId":"user-2","name":"Omar Example"}` | Seen |
| I4 | Each person's event stream shows both messages | `2 2` | Seen |
| I5 | A sign-in is recorded for each person | `true` | Seen |
| I6 | Twenty reads at once, ten from each person | `20 of 20` | Seen |

Both people share one chat and one set of workers. That is how a shared gateway works: it is for a team that trusts its members. People who should not see each other's work get a gateway each.

## Group J: behind an HTTPS front

Checks that the gateway behaves correctly when people reach it through an HTTPS address, as they would in any real deployment. The lab's front is the small Node program from the setup spec (section 6, "An HTTPS front"), listening on `https://tacet.lab.test:8443` and passing everything to the gateway on port 4747. It stands in for a real proxy or load balancer; it is not one.

`curl` is told where `tacet.lab.test` lives and which certificate to trust, so nothing on the machine has to change.

```bash
. ~/tacet-lab/env.sh
"$LAB/stop-gateway.sh"
LAB_PUBLIC_URL=https://tacet.lab.test:8443 node "$LAB/write-settings.mjs"
"$LAB/start-gateway.sh"
nohup node "$LAB/proxy/proxy.mjs" > "$LAB/logs/proxy.log" 2>&1 &
sleep 1; cat "$LAB/logs/proxy.log"

P=https://tacet.lab.test:8443
C=(--noproxy '*' --cacert "$LAB/proxy/cert.pem" --resolve tacet.lab.test:8443:127.0.0.1)
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
K=$(cat "$LAB/secrets/server-key"); J='Content-Type: application/json'; JAR=$(mktemp); HDR=$(mktemp); OUT=$(mktemp)
echo "J1: $(grep -c 'listening on https://tacet.lab.test:8443 (hosted)' "$LAB/logs/gateway.log")"
echo "J2: $(curl -s "${C[@]}" $P/healthz)"
echo "J3: $(code --noproxy '*' http://127.0.0.1:4747/v1/state)"
PASS=$(curl -s "${C[@]}" -X POST $P/v1/passes -H "Authorization: Bearer $K" -H "$J" -d '{"userId":"user-1","name":"Uma Example"}')
URL=$(printf '%s' "$PASS" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.url')
TOKEN=$(printf '%s' "$PASS" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).result.token')
echo "J4: $(printf '%s' "$URL" | sed -E 's#/auth/[a-f0-9]{32}$#/auth/<32 hex>#')"
curl -s "${C[@]}" -D "$HDR" -o /dev/null -c "$JAR" "$URL"
echo "J5: $(grep -i '^set-cookie:' "$HDR" | tr -d '\r' | sed -E 's/^[^:]+: //; s/tacet_session=[^;]+/tacet_session=<token>/')"
echo "J6: $(code "${C[@]}" -b "$JAR" $P/v1/state)"
echo "J7: $(code "${C[@]}" -b "$JAR" -X POST $P/v1/chat/messages -H "Origin: $P" -H "$J" -d '{"text":"through the front"}')"
echo "J8: $(code "${C[@]}" -b "$JAR" -X POST $P/v1/chat/messages -H 'Origin: http://127.0.0.1:4747' -H "$J" -d '{"text":"x"}')"
echo "J9: $(code --noproxy '*' -b "$JAR" http://127.0.0.1:4747/v1/state -H 'Host: tacet.lab.test:8443')"
( timeout 6 curl -s -N "${C[@]}" "$P/v1/events?after=0" -H "Authorization: Bearer $TOKEN" > "$OUT" & ); sleep 1.5
PROBE="stream-probe-$(date +%s)"; A=$(date +%s%N)
curl -s "${C[@]}" -o /dev/null -X POST $P/v1/chat/messages -H "Authorization: Bearer $TOKEN" -H "$J" -d "{\"text\":\"$PROBE\"}"
for i in $(seq 30); do grep -q "$PROBE" "$OUT" && break; sleep 0.1; done; B=$(date +%s%N)
echo "J10: $(grep -c "$PROBE" "$OUT") line, after $(( (B-A)/1000000 )) ms"
echo "J11: $(code "${C[@]}" --path-as-is "$P//x/v1/state" -H "Authorization: Bearer $TOKEN")"
echo "J12: $(code --noproxy '*' http://127.0.0.1:4747/v1/state -H 'Host: tacet.lab.test:8443' -H "Authorization: Bearer $TOKEN")"
rm -f "$JAR" "$HDR" "$OUT"; unset TOKEN K PASS URL

# restore
pkill -f "$LAB/proxy/proxy.mjs"; "$LAB/stop-gateway.sh" && node "$LAB/write-settings.mjs" && "$LAB/start-gateway.sh"
```

| ID | Test | Expected | Mark |
|---|---|---|---|
| J1 | The gateway announces the public HTTPS address | `1` | Seen |
| J2 | Health through the front | `ok` | Seen |
| J3 | The gateway's own port, addressed by its own address | `403`: it now answers only to the public name | Seen |
| J4 | A pass's one-time address uses the public HTTPS address | `https://tacet.lab.test:8443/auth/<32 hex>` | Seen |
| J5 | The session cookie is marked `Secure` | `tacet_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800; Secure` | Seen |
| J6 | The cookie signs in through the front | `200` | Seen |
| J7 | A write from the public address's own origin | `200` | Seen |
| J8 | A write claiming the gateway's inner address as its origin | `403` | Seen |
| J9 | The `Secure` cookie is not sent over plain HTTP | `401`: `curl` withholds it, as a browser would | Seen |
| J10 | A live update arrives through the front promptly | `1 line, after <N> ms` with N well under 1000 (the author saw 20) | Seen |
| J11 | An address starting `//` through the front | `400` | Seen |
| J12 | **Known gap:** the gateway's own port, reached directly with the public name and a valid token | `200` | Seen |

About J12: anything that can reach the gateway's own port can skip the front, by sending the public name itself. Here that port is on `127.0.0.1`, so only this machine can. In a real deployment the gateway's port must be reachable only by the proxy. This is a deployment rule, not something Tacet enforces.

## What this spec does not test

Say in your report that these remain untested; do not try to cover them.

- **Redirect sign-in.** The emulator's sign-in pages are reported incomplete, and there is no real sign-in service here.
- **A real proxy or load balancer.** Group J's front is a 20-line stand-in. It shows Tacet behaves correctly behind an HTTPS address; it says nothing about nginx, Caddy or an AWS load balancer, each of which has its own settings for long-lived event streams and forwarded headers.
- **A worker's conversation resuming after a restart.** The mock agent cannot resume (H26). It needs a real coding agent.
- **Many people or many workers at once.** Group I uses two people and group H two workers. Nothing here measures load.
- **An event stream closing when its sign-in expires.** The shortest sign-in the lab can make lasts an hour. The automated tests cover it.
- **Workers in containers, cloud storage, and the GUI under a path or embedded in another site.** Not built yet.
- **Real coding agents.** The lab uses the mock agent, which follows a script. Whether a real agent's work is any good is not something this lab can show.
- **Windows and macOS.**

## Leave the machine tidy

```bash
. ~/tacet-lab/env.sh
pkill -f "$LAB/proxy/proxy.mjs"             # the HTTPS front, if group J left it running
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
3. **Results table:** one row per test ID (A1 to J12) with pass, differs or not run, and for anything but pass, the actual result or the reason.
4. **Findings:** for each test that differed, what you saw, the exact command, and anything you learned while looking into it. Keep observation and guess apart: say "the gateway answered 401" separately from "I think the certificate was not trusted".
5. **The emulator's Cognito:** did sign-in with its tokens work (F2, F3, F7)? If not, what exactly differed. This is the question the owner most needs answered.
6. **Known gaps confirmed:** C31, C49 and J12, and the mock's limit at H26, with what you saw.
7. **Not tested:** the list above, plus anything you skipped.

Attach or quote `gateway-tests.log` and `work-cycle.log`. Do not include the session secret, the server key or any token; quoting an issuer address, a pool id or an app id is fine.
