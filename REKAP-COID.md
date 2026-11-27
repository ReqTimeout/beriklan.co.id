# REKAP .co.id — Sudah vs Belum

> **Tanggal:** 25 September 2026 (±15:00 WIB / 08:00 UTC)
> **Worker live:** `0eb6ff78-f041-4e14-a6e2-bfa664877fb4` (1 Okt, FIX kalibrasi §8.2) · rantai: 0eb6ff78 → e39e42ad → efd8482e → 13d29c71 · cron: `0 * * * *` (1 slot)
> **Jawaban singkat:** TIDAK, belum semua. Yang hidup & sehat: publish, indexing, email (mulai besok), growth. Fase 4 dieksekusi 30 Sep (mekanisme terverifikasi, gate observasi berjalan). Fase 5 DI-SKIP user 30 Sep (⏸️, bukan tertunda biasa). Yang sudah tuntas: Fase 8 penuh termasuk probe eksternal (jalur VPS, bukan GitHub Actions). Fase 4/6/7/8 🟡 berjalan sendiri (gerbang waktu).

**⚠️ Hindari salah baca:** "Seri 4.0" (4.0a–4.0e = recovery pasca-refactor, SUDAH live) BUKAN "Fase 4" (Indexasi & Pertumbuhan — baru dieksekusi sebagai fase 30 Sep, lihat §Fase 4).

---

## 1. STATUS PER FASE

| Fase | Status | Ringkasan |
|---|---|---|
| 0 Stabilisasi | ✅ 7/9 (0.5 ⏸️, 0.11 🚫) | Selesai. 0.5 deprioritized (key lama tak ditemukan), 0.11 cancelled (fallback built-in) |
| 1 Pendarahan | ✅ 16/16 | 1.16 fix cap-nya terbukti jalan di produksi 30 Sep (rejection + batch dibatasi sisa cap) |
| 2 Postgres | ✅ 8/8 | Backfill done. 2.7/2.8 TERBUKTI end-to-end 30 Sep (33 item handed; commit D1 1-2 dtk setelah ack; live 200) |
| 3 R2 dual-read | ✅ terbukti | 30 Sep: fallback FIRE di produksi (200 + `x-source: r2`); sampel backfill 5/5 ada di R2 |
| 4 Indexasi | 🟡 | Dieksekusi 30 Sep: T1.1 gap=0, T1.2 lulus, T1.3/T1.4 gate observasi (bab §Fase 4) |
| 5 Trim D1 | ⏸️ SKIP | 30 Sep: user menunda (risiko vs manfaat belum sepadan). Bukan darurat — murni optimasi; prasyarat T7.5 (14 hari X-Source:d1 nol, R2 stabil 7 hari, backup, hitung 3-arah) juga belum ada yang terpenuhi. Jangan pernah jalankan tanpa "YA" tertulis baru |
| 6 Industri | 🟡 | 6.1–6.3 + 6.2 impor + 6.9 gate SUDAH dieksekusi 30 Sep (49 frasa wave-1 live di antrian — detail §T4 TASKTRACKER). Sisanya gerbang waktu (refill buffer → draft → gate wave-mode → 45 hari); kebijakan user fixed 30 Sep (gate wave-1 only; sepi viewers = pantau) |
| 7 GEO | 🟡 | Probe SearXNG keyless live via T5 (endpoint + cron VPS 03:40 UTC); **T5.2 llms.txt per-industri LIVE 30 Sep** (blok Panduan per Industri + Last-Updated + news.xml/sitemap; wave state = kontraktor + properti via data, tanpa deploy); evaluasi metrik belum |
| 8 Monitoring | 🟡 | 30 Sep: 8.1 health email di-rich + 8.2 PROXY read-meter & auto-pause LIVE (`e39e42ad`). **1 Okt: §8.2 DIKOREKSI (`0eb6ff78`)** — proksi overcount baris-terpindai (bukan tagihan CF) + ambang 3M salah → publish berhenti 2 hari; ambang jadi 500M via `cron_settings d1_autopause_threshold`, meter direset, publish pulih (bukti manual: +5, hari ini 7/15). 8.3 probe eksternal HIDUP via cron VPS 5-menit (`/opt/seo-pipeline/app/probe-coid.sh`, pengganti GitHub Actions; workflow di-push sempat DIHAPUS `ba4f91a`) |

---

## 2. SUDAH ✅ (dengan bukti)

### Fase 0
- 0.1, 0.3, 0.4, 0.6 (vars cleanup — ADMIN_TOKEN hanya via secret), 0.8, 0.9 (re-scope), 0.13

### Fase 1
- **1.1** cap publish 15/hari + batch 5 (live; TAPI lihat §3 temuan 25 Sep — cap jebol via jalur manual)
- **1.2** growth loop aktif (GSC secret return 993–3.556 rows, 24 Sep)
- **1.4a–e** lima sub-fix (cap, index, LIMIT 50 → 8,3 MB jadi 24,9 KB, dst.)
- **1.8** queue hoist, **1.9** news.xml 825 URL, **1.11** BlogFilter mapping, **1.14** runbook verifikasi, **1.15** Zen/Groq fix
- **1.12** satukan kuota GSC (live 25 Sep 00:32; kode masih ada line 2099/9896 pasca-4.0)
- **Seri 4.0a–e** (25 Sep): email-send pindah ke time-gate `m%15===0`, IndexNow 50→100, email queue cleanup (DELETE 1.152 corrupt), growth thresholds turun → ctr-fix `fixed=3` di run pertama

### Fase 2
- **2.0–2.6**: schema audit, NDJSON export, backfill 7/7 tabel byte-identical, re-skoring (2.990 `service=''` → rejected)

### Operasional hari ini (observasi 25 Sep)
- Publish: 32 artikel (pipeline HIDUP)
- IndexNow: batch 100/firing per jam
- Email: cron resumed, mulai kirim besok 00:00 UTC (quota 95/100 hari ini)
- Growth: enrich + ctr-fix + gsc-loop return kandidat (tidak lagi 0)
- Draft buffer: 349 (aman, ~23 hari pada cap 15)

---

## 3. BELUM ⬜ / 🟡 (dengan apa yang kurang)

### ✅ 1.16 — fix cap drafts/commit TERBUKTI JALAN (30 Sep)
- **Temuan 25 Sep:** publish 32 vs cap 15. Akar: `POST /api/admin/drafts/commit` (`handleAdminDraftsCommit`) commit `LIMIT 50` **tanpa cek cap**.
- **Fix 1.16 TER-DEPLOY + TERBUKTI JALAN (30 Sep):** guard `remainingTodayCap` sudah ikut ter-deploy sejak deploy berikutnya pasca-25 Sep. Bukti produksi: POST manual dengan cap dipaksa rendah → `{"message":"daily limit reached","committed":0,"published_today":15,"daily_limit":1}`; dan commit saat remaining=5 justru hanya 5 (batch di-cap persis sisa). Catatan uji: kolom cap yang dibaca guard = `cron` (bukan `value`) di `cron_settings.publish_daily_limit`; default aman 150 bila nilai tidak valid. Total commit 30 Sep = 15 = pas cap, TIDAK ada jebol.
- Definisi 1.16 di-rewrite (terminologi lama `queue_cursor`/shard kedaluwarsa).

### ✅ 2.7 dual-write PG — TERBUKTI (30 Sep)
- Gate `pipeline_source=vps` aktif + secret terpasang. FIX 2.7b (gerbang per-run `!vpsMode`, bukan flag global) sudah TER-DEPLOY (live `13d29c71`; ikut di `66d15455`/`67d1cad0` juga — ada di `bak-t6`). Bukti dual-write jalan lagi: enqueue PG terbaru `2026-09-30 02:00:13 UTC` (sebelum fix: stagnan sejak 25 Sep).

### ✅ 2.8 sakelar VPS pull — TERBUKTI end-to-end (30 Sep)
- Rantai timestamp sinkron: `coid.publish_outbox.handed_at = 01:00:09 UTC` (pull+ack) → `generated_drafts.committed_at = 01:00:10–13` (publish D1, 1–2 dtk kemudian) → live `200 x-source: d1` (mis. `paket-jasa-iklan-tiktok-untuk-busana-di-surabaya/bandung/yogyakarta/semarang/medan`).
- Total status outbox: 33 `handed`, 5 `ready`. Rollback tetap 1 query (`UPDATE cron_settings SET cron='d1' WHERE name='pipeline_source'`).

### ✅ Fase 3 R2 dual-read — TERBUKTI FIRE (30 Sep 2026, 01:5x UTC)
- Uji terkontrol di produksi: objek sementara `coid/blog/r2-dualread-test-*.json` HANYA di R2 (0 baris di D1) → `GET /blog/<slug>/` = **200, `x-source: r2`, `x-cache: MISS`**, body mengandung penanda "Disajikan dari cache R2". Jalur D1-miss → R2 fallback hidup end-to-end. Objek test sudah DIHAPUS (`--remote`, "does not exist" terverifikasi); URL test tetap 200 dari cache worker maks 1 jam lalu 404 (tidak ter-link, tidak ter-index).
- Instrumen diagnosis sementara sempat di-deploy (`912bcae3`) → **sudah di-rollback ke `66d15455`** (versi bersih, terverifikasi di deployments list + slug known-d1 200 `x-source: d1`).
- Sampel completeness backfill: 5 slug acak dari `posts_meta` → **5/5 objek ada di R2** (bucket `idberiklan`, baca via `--remote`).
- ✅ SUDAH DIPERBAIKI (30 Sep, versi `13d29c71`): `/api/admin/r2/status` kini menghitung SUNGGUHAN objek `coid/blog/` via `QUEUE.list()` (cursor) + sample kehadiran via `get()`. Hasil pertama: D1=16.858, R2=16.819, delta=39. Klaim lama "list butuh API scope" ternyata salah (binding `list()` tidak butuh token).
- ✅ DELTA 39 DITUTUP (30 Sep): probe keberadaan 506 kandidat via CLI paralel → tepat 39 MISS (= delta; validasi silang). Upload hanya-39 via `POST /api/admin/r2/backfill` body-mode (bukan full re-backfill, agar objek hasil T2-sync tidak ter-downgrade payload tanpa seo override): `written:39 failed:0`. Cek ulang: **D1=16.858 · R2=16.858 · delta=0 · sample 10/10**. Jaga delta: T2 sync menulis R2 saat publish/refresh; kalau naik lagi, panggil endpoint yang sama dengan batch miss-only.
- ⚠️ PITFALL baru: `wrangler r2 object put/get` TANPA `--remote` operasi di storage lokal (warning "Use --remote…" mudah terlewat) — hampir bikin kesimpulan salah "fallback mati". Selalu `--remote` untuk uji bukti.

### ✅ Sampah telepon era-WP + varian display — BERSIH (30 Sep 2026, versi live `efd8482e`)
- **D1 `posts_content`:** 3 ronde UPDATE REPLACE (68+21+54+2+16+9 stmt) atas varian `wa.me/628X{3,}`, `0812 3456 7890`, `0812-XXXX-XXXX`, `08XXXXXXXX`, `085X-XXXX-XXXX`, `[nomor WhatsApp( Anda)]`, `wa.me/<nomor.whatsapp>`, `wa.me/628...`, `+628xxx…`, anchor `628xxxxxxxxx` → semua → `wa.me/62811919328` / `0811-9193-328`. Sweep akhir: **sisa 2 baris = teks edukatif sengaja dipertahankan** (`youtube-ads-lampung` "misal Hubungi WA 08xx-xxxx"; `workshop-digital-marketing-lombok` "biasa bermula +62 8xx-xxxx-xxxx"). Backup baris asal: `/tmp/d1_junk_rows.json`.
- **`src/data/posts.json`:** 421 entri terdampur (bukan 3 seperti catatan lama) + varian kurung siku → 593 field dibersihkan (regen + `posts-index.json` ulang, excerpt clean). **Statis source:** 29 file `.astro` dinormalisasi — `+62 81-1919-328` → `+62 811-9193-328`, `081-1919-328` → `0811-9193-328`, dan `081-1919-328` dibuang dari description ±26 halaman kota `jasa-iklan-youtube` (residual grep = 0). `dist` junk files = 0 sebelum deploy.
- **R2 full-refresh:** backfill `source=d1` keyset via `next_offset` (86 halaman, 16.858 tertulis, 0 gagal, ±18 mnt). Pitfall baru: parameter `offset` endpoint itu = **slug keyset, bukan angka** — loop offset numerik hanya menulis ulang 200 slug pertama (terdeteksi dari `synced_at` lama; tidak merusak, idempoten). Verifikasi sampel 5 slug (kepala–ekor alfabet): `synced_at` fresh semua, junk=0. `/api/admin/r2/status`: D1=16.858 · R2=16.858 · delta=0 · sample 6/6.
- **Deploy:** `npm run build` lolos → `npx wrangler deploy` → versi **`efd8482e-d1dd-4eef-a575-09638cb5d3a0`**. Health: `/` `/kontak/` `/jasa-iklan-youtube/bandung/` `/blog/iklan-facebook-bandung/` `robots.txt` `sitemap.xml` = 200; live `/kontak/` 3× canonical 0× varian lama; artikel live junk=0. Bug regex pribadi yang dilaporkan jujur: `[Ww]hatsapp` tidak menangkap `WhatsApp` (A tengah kapital) — tertangkap oleh residual sweep, diperbaiki ronde 2.

### 🟡 Fase 4 Indexasi — DIEKSEKUSI 30 Sep (mekanisme terverifikasi; observansi berjalan)
- **T1.1 (4.1) ✓ TANPA KERJA:** gap query `posts_meta` vs `pending_indexing` = **0** — semua 16.858 URL blog (total antrian 17.300: pending 16.951 · gsc_submitted 280 · indexed 69) sudah terantri. Backfill PG→antrian di sesi 4.0b ternyata sudah tuntas.
- **T1.2 (4.2) ✓ hari-1:** `GET /api/cron/indexnow?count=5` → `{ok:true, submitted:5, indexnow_failed:0, engines:4}`; keyLocation `/<key>.txt` = 200 (32 B). Acceptance "3 hari failed=0" → gate observasi 30 Sep–2 Okt.
- **T1.3 (4.3) sinyal pertama ✓:** `growth_log` hidup — freshness 30 Sep 04:00, winner-enrich 31 / winner-new 23 / winner-rewrite 3 (29 Sep 20:14), enrich 7, ctr-fix 6. Acceptance 7 hari berturut → gate s.d. ~6 Okt.
- **T1.4 (4.4) mekanisme ✓, eksekusi menunggu matang:** `index-verify?count=20` → `ok:true, checked:0, "no URLs due"` BUKAN kegagalan — seleksi butuh `gsc_submitted_at < now-2d` dan kohort tertua baru `2026-09-28 09:01 UTC` → inspeksi nyata pertama 1–2 Okt otomatis oleh cron 6-jam (kuota `iv_quota_remaining=300` sehat). Bukti historis sehat: 70× "Submitted and indexed", "URL is unknown to Google" terakhir 5 Sep (tidak ada baru). Temuan dilaporkan, TIDAK disentuh: 16 baris terverifikasi `Not found (404)` di daur-ulang pending.
- **Exit fase diukur nanti:** drain rate pending turun + GSC 28-hari clicks vs baseline 159 (laporan mingguan T7.4).

### 🟡 Fase 5–8 — status per 30 Sep (5 skip, 6–7 berjalan, 8 belum)
- **5 Trim D1:** ⏸️ **DI-SKIP user 30 Sep** (kekhilafan takut hapus massal — diluruskan: bukan hapus semua, tapi tetap ditunda). Boleh dibuka lagi HANYA dengan izin tertulis baru + seluruh prasyarat T7.5 terpenuhi; alternatif aman: biarkan D1 membengkak (kuota baca masih longgar) dan andalkan R2+PG sebagai salinan hidup.
- **6 Industri:** 🟡 dijalankan 30 Sep (lihat §T4 TASKTRACKER — penuh bukti). Pointernya: wave-1 = **49 frasa** (21 exact Google-Suggest + 28 derivative), bukan 400–700; sudah terimpor `source='industry-wave1'` prio 91–93 (0 duplikat, dedupe endpoint terbukti). Status 30 Sep sore: 49 pending, **belum masuk `hourly_candidates`** (semua buffer terisi, sisa ≥60 → refill belum trigger; estimasi ±1 minggu). `quality-gate.mjs` sudah dibangun + diuji; `--apply` SENGAJA tidak dijalankan (ambang §7 menolak 60/60 draft pool → akan menghentikan pipeline). **2 keputusan user — RESOLVED 30 Sep:** (A) quality gate HANYA berlaku utk draft `source='industry-wave1'`; pool lama tetap publish tanpa disentuh (jalankan `quality-gate.mjs --source industry-wave1`, JANGAN pernah `--apply` ke pool umum) · (B) 3.015 baris `sepi viewers`: **pantau saja** — jangan demote/block sampai terukur dampaknya. Q5 (.my) masih terpisah.
- **7 GEO:** 🟡 probe SearXNG keyless SUDAH live via T5 (endpoint publik `/api/geo/answer` + job VPS cron 03:40 UTC, dua domain) — evaluasi metrik share/marker belum (run malam pertama baru 30 Sep). **T5.2 SELESAI 30 Sep:** `llms.txt` sudah punya blok "Panduan per Industri" (ditenagai row D1 `industry_wave_state`, wave baru = cukup UPDATE row, tanpa edit kode/deploy) + `Last-Updated` + link `news.xml`/`sitemap-blog.xml`; `llms-full.txt` 300 artikel (137 KB < 1 MB). Properti (165 artikel sah) ditambahkan ke wave state; kontraktor tampil jujur "sedang kami susun" sampai 37 keyword wave-1 terbit (~1 minggu, gerbang buffer Fase 6).
- **8 Monitoring:** 🟡 8.1+8.2 live 30 Sep `e39e42ad`; **8.2 dikoreksi 1 Okt `0eb6ff78`** (lihat DEPLOY_OPERATIONS §FASE 8). 8.1 = health email ditambah publish-vs-cap/meter/drift-R2/winner-24h/soft-404. 8.2 = Proxy read-meter di `scheduled()` flush ke `cron_settings d1_read_meter_<tgl>`. **BUG 1 Okt (user dapat email auto-pause):** proksi memakai `meta.rows_read` = baris TERPINDAI (full-scan `index-verify` 1 jam = 200M+ unit; kemarin 353JUTA, bukan 19.833 lagi) — BUKAN baris dihasilkan & BUKAN tagihan resmi CF; ambang 3M salah kalibrasi → sync-posts nolak publish sejak 30 Sep sore (8 & 2 artikel, normal 15). `sync-posts` juga TIDAK punya row cron_settings → UPDATE label AUTO-PAUSED no-op; gerbang sebenarnya ya cek-meter-return. **FIX:** reset 2 meter→'0' + INSERT `d1_autopause_threshold`='500000000' + kode baca ambang itu (default 500M, ubah via data tanpa deploy). Bukti manual `POST /api/admin/sync/posts`: `d1_published:5`, tanpa auto_paused, hari ini 2→7. Rantai versi: 0eb6ff78 → e39e42ad → efd8482e. 8.3 = probe VPS 5-menit (`probe-coid.sh`, GitHub Actions dibatalkan user, workflow `5f903ea` dihapus `ba4f91a`); token `COID_ADMIN_TOKEN` di /etc/beriklan-cron.env (600); uji LULUS. 8.5/8.6 docs terisi.

---

## 4. BUTUH KEPUTUSAN USER

| # | Keputusan | Blocking |
|---|---|---|
| D1 | ~~Deploy fix cap-bypass 1.16?~~ SELESAI — terbukti jalan 30 Sep (lihat §1.16) | — |
| Q3 | `run_worker_first` .my: 20 path vs `["/*"]`? | Fase 3.6 .my |
| ~~Q4~~ | ~~Persetujuan DELETE data D1?~~ → **DI-SKIP user 30 Sep** (jangan tawarkan lagi kecuali user membuka sendiri) | Fase 5 |
| Q5 | 4.723 entri `posts.json` .my dirilis bertahap? | Fase 4.5/6 .my |
| Q7 | `trending-generate` .my (`enabled=1`) dibiarkan atau di-pause? | Fase 1.7 .my (nanti) |

---

## 5. FILE TERKAIT

- Tracker: `DOCS-SEO-2026-09-24/TASKTRACKER-SEO-MASTER.md` (baris 1.16 = definisi baru + forensik)
- Dashboard: `DASHBOARD-URLS.md` (token baru `7ff57542…`, token lama 401)
- Migrasi .my: `MY-MIGRATION-GUIDE.md` (§4.9–4.13 lessons dari seri 4.0)
- Kode: `web/src/worker-entry.js` (15.346 baris; backup `.bak-1.16-20260925-145652`)

---

## 6. SEO AUTOMATION REMEDIATION — IN PROGRESS

Detailed execution plan: `SEO-AUTOMATION-REMEDIATION-PLAN.md`.

**Status:** IN PROGRESS — PHASE 2 SCOPED CHECKPOINT COMMITTED. Indexed-URL safety hold remains active. No deletion, deindexing, push, or deployment was performed. Full production-source parity and fresh dependency installation remain pending.

### Phase 2 scoped commit — 28 November 2026
- Canonical commit `3c95a0c6d3726d8760a7f81a72cb78e67b5c3383`: build provenance, health metadata, metadata tests, and one canonical cron.
- Root commit `712d2c84bb433e9ef6405bd239201a3ef527aa30`: `.gitmodules`, gitlink `web`, root delegation, and Wrangler mirror.
- Fresh clone `dryrun/p2-clean-root-20261128-712d2c8/`: metadata tests 2/2; clean build ID `3c95a0c6d372-clean-d154b07806e9`; source SHA-256 `d154b07806e9937e692741c4df586c63de7cac4435d8b2172ac2f2e8b041c060`.
- Clean build: 10,105 pages; static sitemap counts 19 static, 7,497 blog, 500 city, 10 pillar, and 4,952 tag. The live 17,820 blog-sitemap URLs are Worker/D1-generated and remain a separate parity gate.
- No push or deployment. Publish canonical `3c95a0c` before any future root gitlink push.

### Audit baseline
- `posts_meta`: 17,630; pending indexing: 12,762; publishing cap: 15/day.
- Seven-day cron timeouts: 254/1,199 runs (approximately 21.2%).
- Latest 28-day tracked GSC result: 21,860 impressions and 10 clicks across properties.
- co.id result: 3 clicks from 20,595 impressions.
- 106 draft URLs were found in `pending_indexing`; 82 were already submitted to GSC.
- 944 Google-related rows were classified as TikTok.
- Five of 50 inspected Google/Facebook city pages had mismatched LocalBusiness URLs.
- Live static pages still contradict the approved Core Offer.
- Root now pins `web/` as a submodule, but full production-equivalent reproduction remains pending because earlier mixed Worker/content/config changes are outside the Phase 2-only commit.

### Socio.my control-plane review

Detailed adaptation: `SEO-AUTOMATION-REMEDIATION-PLAN.md` → **Socio.my SEO control-plane adaptation**.

**Verdict:** adapt the monitoring-and-control architecture, not the SMM content model, host-specific code, or current results. The review was read-only; no socio.my or beriklan.co.id production system was changed.

- Reuse: snapshot-only unified reporting with provenance/freshness, live-sitemap URL Inspection rotation, root-cause indexing-lag buckets, per-slug publish gates and quarantine, uniqueness checks, internal-link meshes, JSON-LD/sitemap/LLM/CWV validators, and runner locks/heartbeat/alerts.
- Improve before reuse: D1/live-sitemap authority, separate `unknown` from failures, truthful partial-failure status, fail-closed critical validators, transactional publication with post-deploy verification, full canonical-path checks, parameterized hosts, and unique cron/run identities.
- Implementation slices S0–S5 remain planned: evidence plane; publication integrity; technical validation; indexing diagnosis; content mesh/demand routing; controlled ramp.
- Automatic publishing-volume increases stay disabled until the remediation and approval gates pass.

### Remediation phases
- [ ] Phase 0: Containment, fresh census, and rollback evidence.
- [ ] Phase 1: Prevent unpublished drafts from being served as indexable or submitted.
- [ ] Phase 2: Select one canonical source tree and unify build/Wrangler configuration. **Scoped checkpoint committed and clean-build verified; full production-source parity, fresh install, push, and deployment gates remain pending.**
- [ ] Phase 3: Align visible pages, schema, AEO, order flow, and generator prompts with the Core Offer.
- [ ] Phase 4: Repair Google News, city schema, duplicate FAQ schema, and sitemap freshness.
- [ ] Phase 5: Repair Google-to-TikTok classification, VPS acknowledgement ordering, and indexing queue coverage.
- [ ] Phase 6: Add unique cron identities, truthful partial-failure status, and D1 overload alerts.
- [ ] Phase 7: Add content-quality, metadata, offer, and originality gates before publication.
- [ ] Phase 8: Complete WhatsApp attribution and connect organic traffic to qualified leads.
- [ ] Cross-cutting S0–S5: Implement the improved socio.my-style control plane only after its phase dependencies and approval gates pass.

### Mandatory approval gates
- Explicit approval before any production mutation.
- Explicit approval before D1 content replacement or deletion.
- Explicit approval before deployment or cron changes.
- Explicit approval before deindexing/consolidating existing URLs.
- Explicit approval before resuming programmatic publishing at scale.
- Explicit approval before enabling S0–S5 control-plane jobs, automatic halt recovery, or any production write from the unified report.

### Definition of done
Zero draft indexing incidents; reproducible production; one consistent Core Offer; valid News/city/FAQ/canonical/contact data; correct classification and queue coverage; reliable cron monitoring; quality-gated new content; attributable qualified organic WhatsApp leads; and a provenance-aware SEO control plane with truthful failure semantics and no automatic volume increase before approval.

---

**Maintainer:** Beriklan Digital Agency + Codex AI
**Versi:** 1.14 — Phase 2 scoped commits `3c95a0c` and `712d2c8` created; canonical submodule pin, root delegation/mirror, build provenance, metadata tests, clean build, and Wrangler dry-runs verified; full production-source parity, fresh install, push, and deployment gates pending
