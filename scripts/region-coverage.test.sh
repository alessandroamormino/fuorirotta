#!/usr/bin/env bash
# Gate ROLL-03/ROLL-06 (D-01/D-02/D-04/D-08/D-09/D-11): soglia secca del
# segnale di copertura in entrambe le direzioni, e il contratto HTTP delle
# pagine /[regione] — 200 su una regione viva, 200+noindex su una regione
# ISTAT reale ma non ancora coperta, 404 su uno slug che non corrisponde a
# nessuna regione ISTAT.
#
# S1/S2 usano uno slug/sorgente di prova dedicati (__test_coverage_region__,
# __test_coverage_source__), mai un dato reale: nessuna riga esistente viene
# toccata, stesso idioma di scripts/region-lock.test.sh. S3/S7/S26 (Fase 15,
# 15-03-PLAN.md; Fase 19, 19-02-PLAN.md dopo la ricalibrazione D-07) leggono
# invece i dati REALI gia' nel Postgres locale — lombardia, trentino-alto-adige
# e lazio devono essere state ingerite localmente prima di lanciare questo
# gate: lombardia via `bash scripts/dev-db.sh npx tsx -e` con runRegion()
# (vedi 15-03-SUMMARY.md), trentino-alto-adige via `npm run scrape:local --
# --region trentino-alto-adige` (vedi 19-01-SUMMARY.md), lazio via `npm run
# scrape:local -- --region lazio` (adattatore Roma, 2026-09-20). Puglia non e' asserita da nessuna parte, perche' l'host
# resta bloccato dal difetto TLS verificato in 15-RESEARCH.md. Richiede il
# Postgres locale (scripts/dev-db.sh, D-17) — mai il database di produzione.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd -P)"
repo_root="$(cd -- "${script_dir}/.." >/dev/null 2>&1 && pwd -P)"
cd "${repo_root}"

test_region="__test_coverage_region__"
test_source="__test_coverage_source__"
port="${REGION_COVERAGE_TEST_PORT:-39895}"
test_dist_dir=".next-region-coverage-test"
export NEXT_TEST_DIST_DIR="${test_dist_dir}"
export COVERAGE_TEST_REGION="${test_region}"
# Fase 15 (D-10): comune/provincia di prova per S9/S10 — vuoto finche' non
# viene assegnato piu' sotto, cosi' cleanup() puo' riferirlo senza incorrere
# in una variabile non definita (set -u) se lo script fallisce prima.
test_comune_istat=""
test_province_code="ZZPV"
export COVERAGE_TEST_PROVINCE="${test_province_code}"

tmp_dir="$(mktemp -d)"
server_pid=""

fail() {
  echo "FAIL: $1"
  exit 1
}

psql_dev() {
  docker compose -f "${repo_root}/docker-compose.dev.yml" exec -T postgres-dev \
    psql -U fuorirotta -d fuorirotta_dev -tAc "$1"
}

wait_for_port() {
  local target_port="$1"
  local attempts=0
  while ! (exec 3<>"/dev/tcp/127.0.0.1/${target_port}") 2>/dev/null; do
    exec 3>&- 2>/dev/null || true
    attempts=$((attempts + 1))
    if [[ "${attempts}" -ge 150 ]]; then
      fail "porta ${target_port} non ha risposto entro il timeout"
    fi
    sleep 0.1
  done
  exec 3>&- 2>/dev/null || true
}

stop_server() {
  if [[ -n "${server_pid}" ]]; then
    pkill -P "${server_pid}" 2>/dev/null || true
    kill "${server_pid}" 2>/dev/null || true
    wait "${server_pid}" 2>/dev/null || true
    server_pid=""
    lsof -ti tcp:"${port}" 2>/dev/null | xargs kill -9 2>/dev/null || true
  fi
}

cleanup() {
  stop_server
  psql_dev "DELETE FROM events WHERE source = '${test_source}'" >/dev/null 2>&1 || true
  if [[ -n "${test_comune_istat}" ]]; then
    psql_dev "DELETE FROM comuni WHERE istat_code = '${test_comune_istat}'" >/dev/null 2>&1 || true
  fi
  # S19 interroga /api/events con un comune del Molise: la rotta avvia un
  # refresh in background e prende il lock della regione, poi stop_server lo
  # uccide prima del rilascio. Senza questa riga il lock resta 8 h e fa cadere
  # check:maintenance-locks piu' avanti nella catena (il "lock molise di
  # origine non identificata", trovato il 2026-10-31). Solo i lock nati
  # durante questo gate.
  if [[ -n "${gate_started:-}" ]]; then
    psql_dev "DELETE FROM region_locks WHERE locked_at >= '${gate_started}'" >/dev/null 2>&1 || true
  fi
  rm -rf "${tmp_dir}"
  rm -rf "${repo_root}/${test_dist_dir}"
}
trap cleanup EXIT

if ! docker compose -f "${repo_root}/docker-compose.dev.yml" ps postgres-dev 2>/dev/null | grep -q "Up\|running"; then
  fail "il container postgres-dev non e' in esecuzione. Esegui 'npm run db:dev:up'."
fi

# Stato pulito prima di iniziare, nel caso una run precedente sia rimasta a meta'.
gate_started="$(psql_dev "SELECT now()")"
psql_dev "DELETE FROM events WHERE source = '${test_source}'" >/dev/null

# Letta dal modulo stesso, mai un letterale duplicato qui: se 15-03-PLAN.md
# (o un piano futuro) rimisura la costante, questo gate segue senza bisogno
# di essere toccato — resta comunque una prova della soglia SECCA, agli
# ESATTI due estremi (==soglia, ==soglia+1), non un valore a piacere.
# String(...), mai il numero nudo (fix Rule 3, 19-01): console.log colora i
# numeri con codici ANSI quando lo stdout supporta i colori o FORCE_COLOR e
# impostata, anche senza un TTY — il regex ^[0-9]+$ sotto falliva su un
# valore corretto ma colorato, un difetto preesistente scoperto solo in
# questa sessione perche' l'ambiente aveva FORCE_COLOR impostata.
coverage_threshold="$(bash scripts/dev-db.sh npx tsx -e '
import("./lib/coverage/liveRegions").then((m) => { console.log(String(m.COVERAGE_THRESHOLD)); process.exit(0) })
' 2>&1)"
[[ "${coverage_threshold}" =~ ^[0-9]+$ ]] || fail "impossibile leggere COVERAGE_THRESHOLD da lib/coverage/liveRegions.ts: ${coverage_threshold}"

# --- S1: soglia secca, direzione bassa — esattamente COVERAGE_THRESHOLD
# eventi futuri per la regione di prova: non e' viva. Con soglia 0 questo
# inserisce zero righe, che e' anche la prova che getLiveRegions() non
# solleva eccezioni quando una regione non ha alcuna riga: il gruppo per
# __test_coverage_region__ non esiste affatto nel risultato di groupBy.
if [[ "${coverage_threshold}" -gt 0 ]]; then
  psql_dev "INSERT INTO events (source, source_id, title, date_start, region, canonical_category) SELECT '${test_source}', 't' || gs, 'Evento di prova copertura', now() + interval '1 day', '${test_region}', 'Altro' FROM generate_series(1, ${coverage_threshold}) AS gs" >/dev/null
fi

s1_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getLiveRegions } = await import("./lib/coverage/liveRegions")
  const live = await getLiveRegions()
  console.log(live.has(process.env.COVERAGE_TEST_REGION as string) ? "true" : "false")
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
[[ "${s1_output}" == "false" ]] || fail "S1: con ${coverage_threshold} eventi futuri (== COVERAGE_THRESHOLD) la regione di prova risulta viva: ${s1_output}"
echo "S1 OK: ${coverage_threshold} eventi futuri (== COVERAGE_THRESHOLD) -> regione di prova NON viva, nessuna eccezione"

# --- S2: soglia secca, direzione alta — un evento futuro canonico IN PIU'
# (== COVERAGE_THRESHOLD + 1): la regione di prova diventa viva.
psql_dev "INSERT INTO events (source, source_id, title, date_start, region, canonical_category) VALUES ('${test_source}', 't$((coverage_threshold + 1))', 'Evento di prova copertura', now() + interval '1 day', '${test_region}', 'Altro')" >/dev/null

s2_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getLiveRegions } = await import("./lib/coverage/liveRegions")
  const live = await getLiveRegions()
  console.log(live.has(process.env.COVERAGE_TEST_REGION as string) ? "true" : "false")
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
[[ "${s2_output}" == "true" ]] || fail "S2: con $((coverage_threshold + 1)) eventi futuri (== COVERAGE_THRESHOLD + 1) la regione di prova NON risulta viva: ${s2_output}"
echo "S2 OK: $((coverage_threshold + 1)) eventi futuri (== COVERAGE_THRESHOLD + 1) -> regione di prova viva"

psql_dev "DELETE FROM events WHERE source = '${test_source}'" >/dev/null

# --- S8: un evento IN CORSO conta quanto uno futuro (2026-09-20). Righe
# sintetiche con date_start nel PASSATO e date_end nel FUTURO: con la regola
# precedente (`date_start >= oggi`) il conteggio per la regione di prova
# sarebbe ZERO e l'asserzione fallirebbe, quindi questo blocco non e' vacuo —
# e' la prova della regola nuova, e non dipende da quali dati reali siano
# stati ingeriti ne' da che giorno sia oggi. La stessa finestra che
# app/api/events/route.ts usa per MOSTRARE gli eventi (bugfix 2026-09-10).
psql_dev "INSERT INTO events (source, source_id, title, date_start, date_end, region, canonical_category) SELECT '${test_source}', 'c' || gs, 'Evento di prova in corso', now() - interval '30 days', now() + interval '30 days', '${test_region}', 'Altro' FROM generate_series(1, $((coverage_threshold + 1))) AS gs" >/dev/null

s8_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getLiveRegions } = await import("./lib/coverage/liveRegions")
  const live = await getLiveRegions()
  console.log(live.has(process.env.COVERAGE_TEST_REGION as string) ? "true" : "false")
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
[[ "${s8_output}" == "true" ]] || fail "S8: $((coverage_threshold + 1)) eventi IN CORSO (iniziati un mese fa, finiscono fra un mese) non rendono viva la regione di prova — il segnale di copertura conta di nuovo i soli dateStart futuri, e diverge da cio' che /api/events mostra: ${s8_output}"
echo "S8 OK: $((coverage_threshold + 1)) eventi in corso (date_start nel passato, date_end nel futuro) -> regione di prova viva"

psql_dev "DELETE FROM events WHERE source = '${test_source}'" >/dev/null

# --- S3: getLiveRegions() su DATI REALI (Fase 15, D-14; Fase 19, D-07) —
# lombardia e trentino-alto-adige devono comparire dopo l'ingestione locale
# di 19-01-PLAN.md.
#
# 2026-09-20: qui c'era l'asserzione opposta su emilia-romagna (ASSENTE con 5
# eventi futuri). Non vale piu', e non perche' la soglia sia cambiata: la
# FINESTRA e' cambiata. getLiveRegions() conta ora gli eventi DISPONIBILI (in
# corso o futuri), la stessa finestra che /api/events usa per mostrarli —
# prima contava i soli `dateStart >= oggi` e dichiarava spenta una regione
# che la mappa mostrava piena. Misurato sul Postgres locale quel giorno:
# emilia-romagna 10 -> 25, lazio 8 -> 37. Entrambe passano sopra soglia.
#
# lazio e' asserita PRESENTE apposta: e' il caso che prova la regola nuova
# sui dati reali, perche' l'adattatore Roma porta soprattutto mostre e
# rassegne gia' cominciate (8 eventi che iniziano dopo oggi, 37 disponibili).
# Con la regola vecchia sarebbe spenta.
#
# veneto e' asserita ASSENTE: regione ISTAT reale, con eventi in catalogo (7
# disponibili) ma sotto COVERAGE_THRESHOLD — la soglia secca provata nella
# direzione bassa sui dati reali, non solo sui sintetici di S1.
#
# Puglia NON viene asserita qui: l'host resta bloccato dal difetto TLS
# verificato (15-RESEARCH.md Pitfall 2), quindi non e' mai stata ingerita in
# questo ambiente — asserirla qui la farebbe fallire per un motivo di rete
# che questo gate non ha modo di risolvere, non per un difetto del segnale.
s3_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getLiveRegions } = await import("./lib/coverage/liveRegions")
  const live = await getLiveRegions()
  console.log(JSON.stringify([...live].sort()))
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
printf '%s' "${s3_output}" | grep -q '"lombardia"' || fail "S3: getLiveRegions() non contiene 'lombardia' sui dati reali: ${s3_output}"
printf '%s' "${s3_output}" | grep -q '"trentino-alto-adige"' || fail "S3: getLiveRegions() non contiene 'trentino-alto-adige' sui dati reali (ingestione mancante? vedi 19-01-SUMMARY.md): ${s3_output}"
printf '%s' "${s3_output}" | grep -q '"lazio"' || fail "S3: getLiveRegions() non contiene 'lazio' sui dati reali — o manca l'ingestione di Roma, o la finestra e' tornata a contare i soli dateStart futuri: ${s3_output}"
printf '%s' "${s3_output}" | grep -q '"veneto"' && fail "S3: getLiveRegions() contiene 'veneto', che ha eventi in catalogo ma sotto COVERAGE_THRESHOLD=${coverage_threshold}: ${s3_output}"
echo "S3 OK: getLiveRegions() su dati reali contiene lombardia, trentino-alto-adige e lazio, e non contiene veneto: ${s3_output}"

# --- Setup comune di prova per S9/S10 (soglia secca sulla provincia, D-10) -
# Un comune di prova dedicato (mai un comune reale): getLiveProvinces() legge
# la provincia via JOIN comuni.province_code, non ha una colonna "region" di
# prova da riusare come S1/S2.
psql_dev "DELETE FROM comuni WHERE istat_code = 'ZZ9999'" >/dev/null
test_comune_istat="ZZ9999"
# CTE con SELECT esterno (stesso idioma di territorial-backfill.test.sh): psql
# -tAc stampa comunque il tag "INSERT 0 1" dopo un INSERT ... RETURNING anche
# in modalita' tuples-only, corrompendo la cattura della sola colonna id.
test_comune_id="$(psql_dev "WITH ins AS (INSERT INTO comuni (istat_code, name, province_code, province_name, region_code, region_name) VALUES ('${test_comune_istat}', '__test_coverage_comune__', '${test_province_code}', '__test_coverage_province__', 'ZZ', '${test_region}') RETURNING id) SELECT id FROM ins")"

# --- S9: soglia secca provincia, direzione bassa — esattamente
# COVERAGE_THRESHOLD eventi futuri agganciati al comune di prova: la
# provincia di prova non e' viva. Stessa logica di S1, un livello sotto.
if [[ "${coverage_threshold}" -gt 0 ]]; then
  psql_dev "INSERT INTO events (source, source_id, title, date_start, comune_id, canonical_category) SELECT '${test_source}', 'p' || gs, 'Evento di prova copertura provincia', now() + interval '1 day', ${test_comune_id}, 'Altro' FROM generate_series(1, ${coverage_threshold}) AS gs" >/dev/null
fi

s9_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getLiveProvinces } = await import("./lib/coverage/liveRegions")
  const live = await getLiveProvinces()
  console.log(live.has(process.env.COVERAGE_TEST_PROVINCE as string) ? "true" : "false")
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
[[ "${s9_output}" == "false" ]] || fail "S9: con ${coverage_threshold} eventi futuri (== COVERAGE_THRESHOLD) la provincia di prova risulta viva: ${s9_output}"
echo "S9 OK: ${coverage_threshold} eventi futuri (== COVERAGE_THRESHOLD) -> provincia di prova NON viva"

# --- S10: soglia secca provincia, direzione alta — un evento futuro
# canonico IN PIU' (== COVERAGE_THRESHOLD + 1): la provincia di prova
# diventa viva. Stessa costante di S2 (D-10): nessuna soglia duplicata.
psql_dev "INSERT INTO events (source, source_id, title, date_start, comune_id, canonical_category) VALUES ('${test_source}', 'p$((coverage_threshold + 1))', 'Evento di prova copertura provincia', now() + interval '1 day', ${test_comune_id}, 'Altro')" >/dev/null

s10_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getLiveProvinces } = await import("./lib/coverage/liveRegions")
  const live = await getLiveProvinces()
  console.log(live.has(process.env.COVERAGE_TEST_PROVINCE as string) ? "true" : "false")
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
[[ "${s10_output}" == "true" ]] || fail "S10: con $((coverage_threshold + 1)) eventi futuri (== COVERAGE_THRESHOLD + 1) la provincia di prova NON risulta viva: ${s10_output}"
echo "S10 OK: $((coverage_threshold + 1)) eventi futuri (== COVERAGE_THRESHOLD + 1) -> provincia di prova viva"

psql_dev "DELETE FROM events WHERE source = '${test_source}'" >/dev/null

# --- S11: getProvinceDirectory() esclude i quattro codici provincia sardi
# aboliti dalla riforma del 2016 (15-RESEARCH.md Pitfall 4), anche se la
# tabella comuni li porta ancora per debito di seed della Fase 6.
s11_output="$(bash scripts/dev-db.sh npx tsx -e '
(async () => {
  const { getProvinceDirectory } = await import("./lib/coverage/liveRegions")
  const directory = await getProvinceDirectory()
  const codes = new Set(directory.map((p) => p.provinceCode))
  const leaked = ["OT", "OG", "VS", "CI"].filter((code) => codes.has(code))
  console.log(JSON.stringify(leaked))
  process.exit(0)
})().catch((err) => { console.error("ERROR: " + err.message); process.exit(1) })
' 2>&1)"
[[ "${s11_output}" == "[]" ]] || fail "S11: getProvinceDirectory() contiene ancora codici provincia sardi aboliti nel 2016: ${s11_output}"
echo "S11 OK: getProvinceDirectory() esclude OT/OG/VS/CI (province sarde abolite nel 2016)"

# --- Dev server effimero per S4/S5/S6/S7, Postgres locale reale (D-17) -----
bash scripts/dev-db.sh npx next dev -p "${port}" >"${tmp_dir}/dev-server.log" 2>&1 &
server_pid=$!
wait_for_port "${port}"
echo "ok  dev server locale avviato sulla porta ${port} (scripts/dev-db.sh, Postgres locale)"

# --- S4: /lombardia (regione viva, dati reali) -> 200 -----------------------
resp4="${tmp_dir}/resp4.html"
http_code4="$(curl -s -o "${resp4}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/lombardia")"
[[ "${http_code4}" == "200" ]] || fail "S4: atteso 200 su /lombardia, ottenuto ${http_code4}"
echo "S4 OK: GET /lombardia (regione viva) risponde 200"

# --- S30: /lombardia rende al massimo TERRITORY_PAGE_EVENT_CAP schede e pesa
# meno di 2 MB (Googlebot legge solo i primi 2 MB: con 1.175 schede la pagina
# pesava 6 MB). Il tetto e' letto dal modulo, mai un letterale qui; idioma
# mod.default ?? mod perche' Node 20 vede solo default. lib/eventOrdering.ts non
# tocca il DB, quindi niente dev-db.sh. La riga "N eventi in programma" resta il
# totale vero; React separa i nodi di testo con <!-- -->, tolto prima del grep.
territory_cap="$(npx tsx -e '
import("./lib/eventOrdering").then((mod) => { const m = mod.default ?? mod; console.log(String(m.TERRITORY_PAGE_EVENT_CAP)); process.exit(0) })
' 2>&1)"
[[ "${territory_cap}" =~ ^[0-9]+$ ]] || fail "S30: impossibile leggere TERRITORY_PAGE_EVENT_CAP da lib/eventOrdering.ts: ${territory_cap}"
bytes4="$(wc -c < "${resp4}" | tr -d ' ')"
[[ "${bytes4}" -lt 2000000 ]] || fail "S30: /lombardia pesa ${bytes4} byte, non sotto 2.000.000 (Googlebot legge solo i primi 2 MB)"
cards4="$(grep -oE 'href="/eventi/[0-9]+"' "${resp4}" | sort -u | wc -l | tr -d ' ')"
total4="$(sed 's/<!-- -->//g' "${resp4}" | grep -oE '[0-9]+ eventi in programma' | head -1 | grep -oE '^[0-9]+')"
[[ "${total4}" =~ ^[0-9]+$ ]] || fail "S30: /lombardia non mostra la riga N eventi in programma"
[[ "${total4}" -gt "${territory_cap}" ]] || fail "S30: il totale di /lombardia (${total4}) non supera il tetto (${territory_cap}): i dati locali non bastano a provare il tetto, non e' un difetto del codice"
[[ "${cards4}" -eq "${territory_cap}" ]] || fail "S30: /lombardia rende ${cards4} schede, attese esattamente ${territory_cap} (il tetto)"
grep -q 'href="#province"' "${resp4}" || fail "S30: l'avviso di /lombardia non porta a href=\"#province\""
grep -q 'id="province"' "${resp4}" || fail "S30: /lombardia non ha un elemento id=\"province\" a cui l'avviso possa puntare"
echo "S30 OK: /lombardia pesa ${bytes4} byte (< 2.000.000), ${cards4} schede (tetto ${territory_cap}), totale ${total4}, avviso con ancora #province"

# --- S5: /zzz-non-esiste (slug non ISTAT) -> 404 ----------------------------
http_code5="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/zzz-non-esiste")"
[[ "${http_code5}" == "404" ]] || fail "S5: atteso 404 su /zzz-non-esiste, ottenuto ${http_code5}"
echo "S5 OK: GET /zzz-non-esiste (slug non ISTAT) risponde 404"

# --- S6: /molise (regione ISTAT reale, oggi senza eventi) -> 200 + noindex --
# D-11: mai 404, mai redirect per una regione reale non ancora coperta.
resp6="${tmp_dir}/resp6.html"
http_code6="$(curl -s -o "${resp6}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/molise")"
[[ "${http_code6}" == "200" ]] || fail "S6: atteso 200 su /molise (regione reale, non coperta), ottenuto ${http_code6}"
grep -qi "noindex" "${resp6}" || fail "S6: /molise risponde 200 ma il corpo non contiene 'noindex'"
echo "S6 OK: GET /molise (regione ISTAT reale, non coperta) risponde 200 con noindex"

# --- S7: /trentino-alto-adige (regione ISTAT reale, viva dopo 19-01-PLAN.md)
# -> 200 SENZA noindex — la stessa regione di S3, ma sul contratto HTTP di
# ROLL-06 invece che sul segnale grezzo di ROLL-03. D-11: nessuna differenza
# di stato URL rispetto a prima dell'accensione, solo il contenuto cambia.
resp7="${tmp_dir}/resp7.html"
http_code7="$(curl -s -o "${resp7}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/trentino-alto-adige")"
[[ "${http_code7}" == "200" ]] || fail "S7: atteso 200 su /trentino-alto-adige (regione viva), ottenuto ${http_code7}"
grep -qi "noindex" "${resp7}" && fail "S7: /trentino-alto-adige e' viva (S3) ma la pagina porta ancora 'noindex'"
echo "S7 OK: GET /trentino-alto-adige (regione ISTAT reale, viva) risponde 200 senza noindex"

# --- S26: /veneto (regione ISTAT reale, con eventi in catalogo ma sotto
# soglia) -> 200 CON noindex — l'altra direzione del contratto HTTP che S7
# prova per trentino-alto-adige. D-11 (Fase 15): una regione ISTAT reale non
# coperta risponde SEMPRE 200+noindex, mai 404, mai un redirect. Diverso da
# S6 (/molise, zero eventi): qui la regione ha dei dati, solo non abbastanza
# — il caso piu' facile da rompere per sbaglio.
# 2026-09-20: era /emilia-romagna, che con la finestra "in corso o futuri" e'
# tornata viva (vedi S3).
resp26="${tmp_dir}/resp26.html"
http_code26="$(curl -s -o "${resp26}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/veneto")"
[[ "${http_code26}" == "200" ]] || fail "S26: atteso 200 su /veneto (regione reale sotto soglia), ottenuto ${http_code26}"
grep -qi "noindex" "${resp26}" || fail "S26: /veneto e' sotto soglia (S3) ma la pagina non porta 'noindex'"
echo "S26 OK: GET /veneto (regione ISTAT reale con eventi ma sotto soglia) risponde 200 con noindex"

# --- S15: /lombardia/bergamo (provincia viva, dati reali) -> 200, con
# almeno un link a un evento reale nel corpo. Dato reale (come S3/S6/S7):
# bergamo e' viva sui volumi di lombardia osservati (1.806 eventi futuri
# canonici, S3), non un dato sintetico.
resp15="${tmp_dir}/resp15.html"
http_code15="$(curl -s -o "${resp15}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/lombardia/bergamo")"
[[ "${http_code15}" == "200" ]] || fail "S15: atteso 200 su /lombardia/bergamo, ottenuto ${http_code15}"
grep -qE '/eventi/[0-9]+' "${resp15}" || fail "S15: /lombardia/bergamo risponde 200 ma il corpo non contiene alcun link a un evento"
echo "S15 OK: GET /lombardia/bergamo (provincia viva) risponde 200 con almeno un evento"

# --- S31: stesso tetto sulla pagina provincia (guardia di regressione: passa
# anche a HEAD se bergamo ha al massimo il tetto di eventi, la prova rossa e'
# S30). Il conteggio in testata e' il totale vero e la lista e' piena fino al tetto.
cards15="$(grep -oE 'href="/eventi/[0-9]+"' "${resp15}" | sort -u | wc -l | tr -d ' ')"
total15="$(sed 's/<!-- -->//g' "${resp15}" | grep -oE '[0-9]+ eventi? in programma' | head -1 | grep -oE '^[0-9]+')"
[[ "${total15}" =~ ^[0-9]+$ ]] || fail "S31: /lombardia/bergamo non mostra la riga N eventi in programma"
[[ "${cards15}" -ge 1 ]] || fail "S31: /lombardia/bergamo non rende alcuna scheda"
[[ "${cards15}" -le "${territory_cap}" ]] || fail "S31: /lombardia/bergamo rende ${cards15} schede, piu' del tetto ${territory_cap}"
if [[ "${total15}" -gt "${territory_cap}" ]]; then
  [[ "${cards15}" -eq "${territory_cap}" ]] || fail "S31: /lombardia/bergamo ha totale ${total15} ma rende ${cards15} schede, attese ${territory_cap}"
else
  [[ "${cards15}" -eq "${total15}" ]] || fail "S31: /lombardia/bergamo ha totale ${total15} ma rende ${cards15} schede"
fi
echo "S31 OK: /lombardia/bergamo rende ${cards15} schede su totale ${total15} (tetto ${territory_cap})"

# --- S16: /emilia-romagna/ferrara (provincia esistente, oggi sotto soglia)
# -> 200 + noindex. D-11: mai 404, mai redirect per una provincia reale non
# ancora coperta. Dato reale: in emilia-romagna solo bologna e' sopra soglia
# (14 eventi disponibili, misurato il 2026-09-20); ferrara resta sotto.
resp16="${tmp_dir}/resp16.html"
http_code16="$(curl -s -o "${resp16}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/emilia-romagna/ferrara")"
[[ "${http_code16}" == "200" ]] || fail "S16: atteso 200 su /emilia-romagna/ferrara (provincia reale, non coperta), ottenuto ${http_code16}"
grep -qi "noindex" "${resp16}" || fail "S16: /emilia-romagna/ferrara risponde 200 ma il corpo non contiene 'noindex'"
echo "S16 OK: GET /emilia-romagna/ferrara (provincia ISTAT reale, non coperta) risponde 200 con noindex"

# --- S17: /lombardia/bari (provincia esistente, ma della REGIONE SBAGLIATA)
# -> 404. Una provincia pugliese sotto /lombardia/ non e' una pagina spenta,
# e' un URL sbagliato (T-15-03).
http_code17="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/lombardia/bari")"
[[ "${http_code17}" == "404" ]] || fail "S17: atteso 404 su /lombardia/bari (provincia di un'altra regione), ottenuto ${http_code17}"
echo "S17 OK: GET /lombardia/bari (provincia esistente ma di un'altra regione) risponde 404"

# --- S18: due caricamenti consecutivi della stessa pagina provincia
# elencano gli eventi nello stesso ordine.
resp18="${tmp_dir}/resp18.html"
curl -s -o "${resp18}" --max-time 15 "http://127.0.0.1:${port}/lombardia/bergamo" >/dev/null
order15="$(grep -oE '/eventi/[0-9]+' "${resp15}")"
order18="$(grep -oE '/eventi/[0-9]+' "${resp18}")"
[[ "${order15}" == "${order18}" ]] || fail "S18: due caricamenti consecutivi di /lombardia/bergamo elencano gli eventi in un ordine diverso"
echo "S18 OK: due caricamenti consecutivi di /lombardia/bergamo elencano gli eventi nello stesso ordine"

# --- S19/S20/S21: l'indicatore di copertura di /api/events (D-06/D-07). Id
# comune letti dal DB (mai un letterale numerico congelato): la regione di
# appartenenza e' cio' che conta, non l'id specifico di oggi.
bergamo_comune_id="$(psql_dev "SELECT id FROM comuni WHERE province_code = 'BG' ORDER BY id LIMIT 1")"
molise_comune_id="$(psql_dev "SELECT id FROM comuni WHERE region_name = 'Molise' ORDER BY id LIMIT 1")"
[[ -n "${bergamo_comune_id}" && -n "${molise_comune_id}" ]] || fail "S19: impossibile trovare un comune di prova (bergamo/molise) in tabella comuni"

# --- S19: comuneId di una regione NON coperta (molise) -> indicatore
# region-not-covered, a prescindere dal numero di risultati.
resp19="${tmp_dir}/resp19.json"
curl -s -o "${resp19}" --max-time 15 "http://127.0.0.1:${port}/api/events?comuneId=${molise_comune_id}&limit=1"
grep -q '"coverage":"region-not-covered"' "${resp19}" || fail "S19: /api/events?comuneId=${molise_comune_id} (molise, non coperta) non porta l'indicatore region-not-covered: $(cat "${resp19}")"
echo "S19 OK: /api/events con comuneId di una regione non coperta porta l'indicatore region-not-covered"

# --- S20: comuneId di una regione coperta (lombardia/bergamo) con un
# intervallo di date senza eventi -> indicatore no-events-for-filters.
resp20="${tmp_dir}/resp20.json"
curl -s -o "${resp20}" --max-time 15 "http://127.0.0.1:${port}/api/events?comuneId=${bergamo_comune_id}&dateFrom=2000-01-01&dateTo=2000-01-02&limit=1"
grep -q '"coverage":"no-events-for-filters"' "${resp20}" || fail "S20: /api/events?comuneId=${bergamo_comune_id} (bergamo, filtri vuoti) non porta l'indicatore no-events-for-filters: $(cat "${resp20}")"
echo "S20 OK: /api/events con comuneId di una regione coperta e filtri vuoti porta l'indicatore no-events-for-filters"

# --- S21: ricerca per raggio SENZA comuneId -> nessun indicatore, mai,
# nemmeno a zero risultati (D-07: niente prediche a chi cerca "vicino").
resp21="${tmp_dir}/resp21.json"
curl -s -o "${resp21}" --max-time 15 "http://127.0.0.1:${port}/api/events?lat=41.9&lng=12.5&radius=5&limit=1"
grep -q '"coverage":null' "${resp21}" || fail "S21: /api/events per raggio senza comuneId porta un indicatore di copertura: $(cat "${resp21}")"
echo "S21 OK: /api/events per raggio senza comuneId non porta alcun indicatore di copertura"

# --- S22/S23/S24: la vera lacuna trovata da 15-VERIFICATION.md — S19/S20/S21
# sopra provano solo che l'API decide bene, mai che la superficie di ricerca
# vera (app/HomeClient.tsx, cio' che chi cerca dall'autocomplete vede
# davvero) legga quella decisione. Asserzioni statiche sul SORGENTE del
# componente, non sul dev server: e' proprio l'assenza di un check sul file
# giusto (non sull'endpoint JSON) ad aver lasciato passare la lacuna
# attraverso sia l'esecuzione del piano sia il code review.
home_client="app/HomeClient.tsx"

# --- S22: il componente LEGGE data.coverage dalla risposta di /api/events,
# non lo ricalcola da solo — l'unica fonte della decisione resta
# getLiveRegions() dentro route.ts (D-04, "una funzione sola").
grep -q 'data\.coverage' "${home_client}" || fail "S22: ${home_client} non legge data.coverage dalla risposta di /api/events"
grep -qE 'getLiveRegions|liveRegions' "${home_client}" && fail "S22: ${home_client} importa il segnale di copertura direttamente invece di leggere il campo gia' deciso dall'API (ri-derivazione lato client, vietata da D-04/D-07)"
echo "S22 OK: ${home_client} legge data.coverage, non ri-deriva la copertura lato client"

# --- S23: il ramo events.length === 0 puo' rendere ENTRAMBE le varianti, non
# una sola cablata — CoverageMessage riceve la variante dallo stato
# (variant={coverage}), e il ramo "nessun indicatore" (allarga il raggio)
# resta un percorso distinto nello stesso ramo condizionale.
empty_state_block="$(awk '/events\.length === 0 \? \(/{flag=1} flag{print} /grid-cards/{exit}' "${home_client}")"
[[ -n "${empty_state_block}" ]] || fail "S23: impossibile isolare il ramo events.length === 0 in ${home_client}"
printf '%s' "${empty_state_block}" | grep -q 'coverage ? (' || fail "S23: il ramo a zero risultati non dirama piu' su coverage — le due varianti non sono raggiungibili"
printf '%s' "${empty_state_block}" | grep -q '<CoverageMessage variant={coverage}' || fail "S23: CoverageMessage non e' cablato sulla variante dinamica dello stato coverage"
printf '%s' "${empty_state_block}" | grep -q 'handleWidenRadius' || fail "S23: il ramo coverage===null (ricerca per raggio, D-07) ha perso l'azione 'allarga il raggio'"
echo "S23 OK: il ramo a zero risultati rende entrambe le varianti di copertura, non una sola cablata"

# --- S24: le due copie di CoverageMessage.tsx vivono SOLO li' — nessuna
# ridigitazione qui che potrebbe divergere in silenzio da un aggiornamento
# futuro del testo (il commento di CoverageMessage.tsx lo dichiara esplicito:
# "Il testo vive QUI e solo qui").
printf '%s' "${empty_state_block}" | grep -qi 'aggiungendo nuove fonti' && fail "S24: ${home_client} ridigita il testo di CoverageMessage (region-not-covered) invece di riusare il componente"
printf '%s' "${empty_state_block}" | grep -qi 'allargare le date o il raggio' && fail "S24: ${home_client} ridigita il testo di CoverageMessage (no-events-for-filters) invece di riusare il componente"
echo "S24 OK: nessuna delle due copie di CoverageMessage e' duplicata in ${home_client}"

# --- S25: la stessa lacuna di S22/S23, sull'ALTRA superficie. La colonna
# lista che rende CoverageMessage e' `hidden lg:flex` quando
# mobileView === "map" (HomeClient.tsx): su telefono, in vista mappa, il
# messaggio di copertura non e' nel DOM. Senza questo gate MapEventsRail
# tornava a invitare ad "allargare il raggio" anche dove nessun
# allargamento puo' produrre dati — i due testi che D-06 vuole NON
# intercambiabili, scambiati. S22/S23 non lo vedono: guardano un altro file.
rail="components/map/MapEventsRail.tsx"
[[ -f "${rail}" ]] || fail "S25: ${rail} non esiste"
grep -q 'coverage: CoverageMessageVariant | null' "${rail}" \
  || fail "S25: ${rail} non riceve il segnale di copertura come prop — la vista mappa mobile resta muta sulla copertura"
grep -q '<CoverageMessage variant={coverage}' "${rail}" \
  || fail "S25: ${rail} non rende CoverageMessage sulla variante dinamica"
grep -qi 'aggiungendo nuove fonti' "${rail}" \
  && fail "S25: ${rail} ridigita il testo di CoverageMessage invece di riusare il componente"
grep -qi 'allargare le date o il raggio' "${rail}" \
  && fail "S25: ${rail} ridigita il testo di CoverageMessage invece di riusare il componente"
# Il ramo senza copertura dichiarata (coverage === null, D-07) deve
# conservare il proprio invito a spostare la mappa: e' l'unico caso in cui
# quel gesto ha davvero senso.
grep -q "Sposta la mappa o allarga il raggio" "${rail}" \
  || fail "S25: ${rail} ha perso il messaggio del caso coverage===null (D-07), dove spostare la mappa e' davvero l'azione utile"
grep -q 'coverage={coverage}' "${home_client}" \
  || fail "S25: ${home_client} non passa il segnale di copertura a MapEventsRail"
echo "S25 OK: la vista mappa mobile riceve e rende il segnale di copertura, senza ridigitarne la copy"

# --- S12: la sitemap contiene almeno una voce provincia viva sotto
# /lombardia/ — la soglia e' abbondantemente sotto i volumi reali di
# lombardia (S3/S4), quindi almeno una provincia deve essere sopra soglia.
resp_sitemap="${tmp_dir}/sitemap.xml"
http_code_sitemap="$(curl -s -o "${resp_sitemap}" -w '%{http_code}' --max-time 15 "http://127.0.0.1:${port}/sitemap.xml")"
[[ "${http_code_sitemap}" == "200" ]] || fail "S12: atteso 200 su /sitemap.xml, ottenuto ${http_code_sitemap}"
grep -qE '<loc>[^<]*/lombardia/[a-z0-9-]+</loc>' "${resp_sitemap}" || fail "S12: nessuna voce provincia viva sotto /lombardia/ nella sitemap"
echo "S12 OK: la sitemap contiene almeno una voce provincia viva sotto /lombardia/"

# --- S13: nessuna delle quattro province sarde abolite nel 2016 compare
# nella sitemap, a prescindere dalla soglia (D-10, garantito per costruzione
# da S11 — questa e' la controprova sul documento HTTP effettivo).
for abolished_slug in olbia-tempio ogliastra medio-campidano carbonia-iglesias; do
  grep -q "/${abolished_slug}</loc>" "${resp_sitemap}" && fail "S13: la sitemap contiene una voce per una provincia sarda abolita nel 2016 (${abolished_slug})"
done
echo "S13 OK: nessuna provincia sarda abolita nel 2016 (OT/OG/VS/CI) compare nella sitemap"

# --- S14: due generazioni consecutive della sitemap sugli stessi dati
# producono lo stesso ordine di URL regione/provincia (D-10). Confrontate
# solo le voci regione/provincia/home (escluse le voci evento: il loro
# ordine su pareggio di dateStart e' un comportamento preesistente a questo
# piano, fuori scope qui).
resp_sitemap2="${tmp_dir}/sitemap2.xml"
curl -s -o "${resp_sitemap2}" --max-time 15 "http://127.0.0.1:${port}/sitemap.xml" >/dev/null
locs1="$(grep -oE '<loc>[^<]*</loc>' "${resp_sitemap}" | grep -v '/eventi/')"
locs2="$(grep -oE '<loc>[^<]*</loc>' "${resp_sitemap2}" | grep -v '/eventi/')"
[[ "${locs1}" == "${locs2}" ]] || fail "S14: due generazioni consecutive della sitemap producono un ordine diverso di URL regione/provincia"
echo "S14 OK: due generazioni consecutive della sitemap producono lo stesso ordine di URL regione/provincia"


# --- S27: /lombardia elenca come link le sue province vive, e ognuna e' anche
# in sitemap: la pagina regione non deve linkare un hub che la sitemap non
# dichiara (cioe' una provincia sotto soglia, che risponderebbe noindex).
grep -q 'href="/lombardia/bergamo"' "${resp4}" || fail "S27: /lombardia non linka href=\"/lombardia/bergamo\" nella sezione Province"
for province_slug27 in $(grep -oE 'href="/lombardia/[a-z0-9-]+"' "${resp4}" | sed -E 's#href="/lombardia/([a-z0-9-]+)"#\1#' | sort -u); do
  grep -q "/lombardia/${province_slug27}</loc>" "${resp_sitemap}" || fail "S27: /lombardia linka la provincia ${province_slug27}, che non e' in sitemap"
done
echo "S27 OK: /lombardia linka le sue province vive, tutte presenti in sitemap"

# --- S28: la home linka le regioni vive e nessuna spenta (veneto e molise sono
# sotto soglia per S26 e S6). In next dev la prima compilazione di HomeClient e' lenta.
resp28="${tmp_dir}/resp28.html"
http_code28="$(curl -s -o "${resp28}" -w '%{http_code}' --max-time 120 "http://127.0.0.1:${port}/")"
[[ "${http_code28}" == "200" ]] || fail "S28: atteso 200 su /, ottenuto ${http_code28}"
for live_region28 in lombardia trentino-alto-adige; do
  grep -q "href=\"/${live_region28}\"" "${resp28}" || fail "S28: la home non linka la regione viva /${live_region28}"
done
for off_region28 in veneto molise; do
  grep -q "href=\"/${off_region28}\"" "${resp28}" && fail "S28: la home linka la regione spenta /${off_region28}"
done
echo "S28 OK: la home linka /lombardia e /trentino-alto-adige e nessuna regione spenta"

# --- S29: le briciole della scheda evento linkano Regione e Provincia, ma solo
# se sono hub vivi (in sitemap). Positivo: un evento di /lombardia/bergamo ha
# href="/lombardia" e href="/lombardia/bergamo" nell'HTML del server (la nav e'
# nascosta sotto lg solo via CSS). Negativo: un evento di una regione spenta non
# deve linkare l'hub della sua regione (sarebbe un link a una pagina noindex).
event_id29="$(grep -oE '/eventi/[0-9]+' "${resp15}" | head -1 | cut -d/ -f3)"
[[ -n "${event_id29}" ]] || fail "S29: /lombardia/bergamo non elenca alcun evento da cui partire"
resp29="${tmp_dir}/resp29.html"
http_code29="$(curl -s -o "${resp29}" -w '%{http_code}' --max-time 60 "http://127.0.0.1:${port}/eventi/${event_id29}")"
[[ "${http_code29}" == "200" ]] || fail "S29: atteso 200 su /eventi/${event_id29}, ottenuto ${http_code29}"
grep -q 'href="/lombardia"' "${resp29}" || fail "S29: la scheda /eventi/${event_id29} (provincia di Bergamo) non linka href=\"/lombardia\" nelle briciole"
grep -q 'href="/lombardia/bergamo"' "${resp29}" || fail "S29: la scheda /eventi/${event_id29} (provincia di Bergamo) non linka href=\"/lombardia/bergamo\" nelle briciole"

live_slugs29="$(grep -oE '<loc>https?://[^/<]+/[a-z0-9-]+</loc>' "${resp_sitemap}" | sed -E 's#<loc>https?://[^/]+/([^<]+)</loc>#\1#' | grep -vE '^(privacy|cookie)$')"
live_sql29="$(printf '%s\n' "${live_slugs29}" | sed "s/.*/'&'/" | paste -sd, -)"
off_row29="$(psql_dev "SELECT id || '|' || region FROM events WHERE canonical_event_id IS NULL AND region IS NOT NULL AND region NOT LIKE '\\_\\_%' AND region NOT IN (${live_sql29:-''}) ORDER BY id LIMIT 1")"
[[ -n "${off_row29}" ]] || fail "S29: nel Postgres locale non c'e' nessun evento canonico di una regione spenta: manca il dato per la prova negativa"
off_id29="${off_row29%%|*}"
off_region29="${off_row29#*|}"
resp29b="${tmp_dir}/resp29b.html"
http_code29b="$(curl -s -o "${resp29b}" -w '%{http_code}' --max-time 60 "http://127.0.0.1:${port}/eventi/${off_id29}")"
[[ "${http_code29b}" == "200" ]] || fail "S29: atteso 200 su /eventi/${off_id29}, ottenuto ${http_code29b}"
grep -qE "href=\"/${off_region29}[\"/]" "${resp29b}" && fail "S29: la scheda /eventi/${off_id29} linka l'hub della regione spenta ${off_region29}"
echo "S29 OK: le briciole della scheda evento linkano /lombardia e /lombardia/bergamo (evento ${event_id29}) e nessun hub spento (evento ${off_id29}, regione ${off_region29})"

stop_server

echo "PASS: segnale di copertura (ROLL-03) + finestra 'in corso o futuri' allineata a /api/events (S8, 2026-09-20) + pagine /[regione]/[provincia] (ROLL-06) + sitemap province (ROLL-05) + indicatore di copertura /api/events (ROLL-04, Fase 15 piano 04) + cablaggio su app/HomeClient.tsx e sulla vista mappa mobile (ROLL-04 closure) — S1..S31 verdi"
exit 0
