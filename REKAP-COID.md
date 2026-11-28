# REKAP .co.id — Sudah vs Belum

> **Tanggal:** 27 November 2026 — remediation execution started; 28 November 2026 — indexed-URL safety hold activated, Phase 3 Core Offer audit/matrix/source contract/safe-gate manifest completed, approved Phase 3 local commits created, and Phase 4 P4-A through P4-F exact staged-tree validation plus scoped local web/root commits completed; earlier phase evidence retained below.
> **Worker live (verified 27 Nov):** `556d69e5-4d93-491b-bebf-eeb0594f45ba` at 100% traffic · rollback anchor: `d2c4725e-150b-4d57-9be4-4ec75685290f` · cron config: one hourly expression; `hourly`/`sync-posts` disabled, other controls active.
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
- Bukti remediation: `dryrun/seo-remediation-evidence-2026-11-27/` (manifest, dataset exports, containment pre/post state, SHA-256)
- Bukti Core Offer: `dryrun/p3-offer-audit-20261128-v4.json` dan `dryrun/p3-offer-remediation-matrix-20261128-v3.json`

---

## 6. SEO AUTOMATION REMEDIATION — IN PROGRESS

Detailed execution plan: `SEO-AUTOMATION-REMEDIATION-PLAN.md`.

**Status:** IN PROGRESS — INDEXED-URL SAFETY HOLD; PHASE 2 SCOPED CHECKPOINT COMMITTED; PHASE 3 AUDIT AND MATRIX COMPLETE. Phase 0 and S0 are complete. Phase 1 guards and missing-blog 404 hardening are deployed; the approved 725-row `pending_indexing` bookkeeping cleanup is verified and did not delete article, draft, content, or R2 data. On 28 November 2026 the user instructed continued one-by-one todo execution with no deletion and no `noindex` changes. GSC removals remain cancelled/on hold. Phase 2 commits `3c95a0c` and `712d2c8` pin canonical `web/`, delegate root commands, mirror Wrangler paths/cron, and expose build provenance. Fresh-clone metadata tests, clean build, syntax checks, and Wrangler dry-runs pass. Phase 3 audit v4 and matrix v3 now map 570 commercial/source surfaces and complete article-candidate slug lists; no Phase 3 UI, Worker, content, deployment, push, deletion, or `noindex` change has been made. Full production-source parity, fresh dependency installation, push, and deployment remain gated. Phase 4 P4-A through P4-F are implemented, validated on the exact staged tree, and committed locally as web `5555db25ccaba0a170538d03c580eeaf7e750438` plus the scoped root commit; fresh build and rendered validators pass, while `astro check` retains the 595-diagnostic pre-existing backlog. Generator execution and production mutation remain gated.

### Execution log — 27 November 2026
- Active Worker deployment re-queried: `ce79c0c4-ecb0-4a9e-adb8-21c9cc509de5`, 100% traffic, created 26 October 2026.
- Fresh D1 census: `posts_meta` 17,630; `posts_content` non-empty 17,630; `pending_indexing` 17,401 total / 12,763 pending; `generated_drafts` 17,852; 24h cron runs 174, failed 0, timeout-or-≥29s 27.
- Fresh R2 census: 17,630 `coid/blog/` objects; D1-minus-R2 delta 0; sample missing 0.
- Rollback-target smoke checks passed: homepage, blog index, known D1 article, `robots.txt`, `sitemap.xml`, `sitemap-blog.xml`, `news.xml`, and `/api/health` all returned 200.
- R2-only fallback re-verified with a temporary non-linked object: 200, `x-source: r2`, `x-cache: MISS`; object deleted afterward and R2 count returned to 17,630.
- Source-reproducibility warning confirmed: the live behavior matches `web/src/worker-entry.js`, while root `src/worker-entry.js` is a different older tree. Phase 2 must select and commit one canonical source before any deployment.
- Phase 0.3 evidence bundle exported to `dryrun/seo-remediation-evidence-2026-11-27/`: 107 draft queue URLs (82 already GSC-submitted), 944 Google-related rows classified as TikTok, 909 queued blog URLs absent from `posts_meta`, 50 city pages checked with 5 LocalBusiness URL mismatches, and 3,583 Core Offer phrase matches. All JSON parsed successfully, no credential-pattern matches were found, and `SHA256SUMS` was written.
- Pre-containment live state verified: `hourly` and `sync-posts` enabled, `pipeline_source=vps`, and 15 drafts committed on each of the last seven days.
- Approved containment applied at 14:32 UTC: one atomic D1 update changed exactly 2 rows, setting `hourly` and `sync-posts` to `enabled=0` with a manual SEO-remediation label. `indexnow`, `gsc-indexing`, `email-send`, and `lead-pipeline` remain enabled. Pre/post state and rollback SQL are preserved in the evidence bundle.
- Runtime containment verification passed at 15:03 UTC: zero `hourly`/`sync-posts` cron rows after 14:55 UTC, zero draft commits after 14:32 UTC, and zero new posts after 14:32 UTC. Evidence is recorded in `containment-runtime-verification-2026-11-27.json`.
- Post-containment checks passed: homepage, blog index, `robots.txt`, sitemap index, blog sitemap, `news.xml`, and `/api/health` all returned 200; D1 counts remained unchanged; all 11 evidence checksums verified; targeted `git diff --check` passed.
- S0 generator added at `scripts/seo_evidence_report.py` with SELECT-only D1 guards, GET-only sitemap reads, provenance/freshness, complete delta manifests, bounded action samples, external-call accounting, contract validation, atomic writes, and SHA-256 artifacts. `scripts/test_seo_evidence_report.py` passes all 16 regression tests.
- Two consecutive S0 snapshots completed with identical reconciliation counts. Final evidence: `dryrun/seo-evidence/seo-evidence-20261127T153121Z-fffc7923/`; all three JSON artifact checksums and the independent contract validation passed.
- S0 reconciled 17,820 expected published URLs to 17,820 live blog-sitemap URLs with zero D1/sitemap delta. It identified 725 unpublished/unmatched queue URLs (673 already GSC-submitted), 1,274 published URLs missing from the queue, and 15,800 unknown index states.
- Corrected measured indexing metric: 566 `Submitted and indexed` URLs out of 1,602 measured rows (35.33%); unknown rows remain outside the denominator. Separated sitemap date semantics: 1,962 URLs ignore later `iso_updated` values, with zero unexplained date mismatches.
- S0 overall status is `degraded` because the local GSC snapshot is stale and uses `www`; all 10 D1 reads and 10 public sitemap GETs succeeded, GSC APIs were skipped, and D1 writes remained zero.
- Phase 1 local implementation added `web/src/publication-policy.js` and surgical Worker guards: known drafts return uncacheable 404, versioned cache keys bypass old leaked responses, publication checks run before indexing limits, manual/admin enqueue paths re-verify publication, R2 rejects explicit unpublished payloads, and Article dates are UTC-normalized or omitted.
- Phase 1 discovery audit confirms sitemap, posts index, News, `llms.txt`, `llms-full.txt`, and related links use `posts_meta` or committed drafts only. No public RSS/feed route exists.
- Phase 1 regression suite `web/tests/publication-policy.test.mjs` passes 18/18 tests. Worker/policy/test syntax checks pass. Wrangler 4.110.0 dry-run succeeds with expected bindings and exits before upload; the only warning is the pre-existing missing Astro base tsconfig.
- Phase 1 pre-edit Worker backup SHA-256: `c50806d6b88bbc9faaf842a377aa9a927838fc6c2caacdf4d21a843264db290c`; verified local Worker SHA-256: `747d8d4c4c85da33eb3ed844846df096daa0e87e7eda27c8744a2306dbff2ab7`.
- Approved Phase 1 deployment completed at 17:19 UTC as `d2c4725e-150b-4d57-9be4-4ec75685290f`, confirmed at 100% traffic; rollback anchor is `ce79c0c4-ecb0-4a9e-adb8-21c9cc509de5`.
- Post-deploy smoke checks passed for homepage, blog index, a published article, health, sitemap, News, both LLM artifacts, and posts index. Six draft-only URLs returned 404 with `no-store` and `noindex, nofollow`; their exact URLs/slugs were absent from the live blog sitemap and posts index.
- One evidence URL, `jasa-iklan-instagram-terpercaya`, correctly returned 200 because it has both a published `posts_meta` article and a draft row. Reconciliation must preserve this published URL and use collision-aware classification.
- Containment remained effective: latest draft creation was 14:00:48 UTC and latest commit was 02:00:50 UTC, both before 14:32 UTC containment. Pending indexing rose from 12,763 to 12,765 while indexing controls remained enabled.
- Added `--phase1-manifest` to the snapshot-only evidence generator; its regression suite passes 20/20 tests. Artifact: `dryrun/seo-reconciliation/seo-reconciliation-20261127T174811Z-59b37930/`; both JSON checksums verified.
- The fresh manifest contains 729 unique queue rows: 725 unpublished/unmatched candidates plus 4 protected published/draft collisions. All 729 live GET probes and all D1 reads succeeded with zero D1 writes and zero GSC API calls.
- Manifest decisions: 697 verified queue-removal candidates (673 with GSC-removal candidates and 24 queue-only), 4 protected published collisions, and 28 holds. Independent invariants passed for IDs, probes, approval flags, publication state, and GSC evidence.
- All 28 holds are unmatched rows with no draft and a generic 404/no-store response lacking `X-Robots-Tag`; eight were previously submitted/indexed. They remain excluded from cleanup/removal pending post-deployment verification.
- Hold policy implemented and deployed: final missing-blog 404 responses use `no-store` plus `noindex, nofollow` in both static-404 and asset-error fallbacks; valid D1/R2/static 200 responses and non-blog 404s are unchanged.
- Missing-404 pre-edit backup: `web/src/worker-entry.js.bak-p1-missing-404-20261127`, SHA-256 `747d8d4c4c85da33eb3ed844846df096daa0e87e7eda27c8744a2306dbff2ab7`; verified local Worker SHA-256: `a527a0b6822658a30121b0f24ed9a3c6d2a3fec1376bdec7ac53f20e27594dbc`.
- Approved header-hardening deployment completed at 18:07 UTC as `556d69e5-4d93-491b-bebf-eeb0594f45ba`, confirmed at 100% traffic; immediate rollback anchor is `d2c4725e-150b-4d57-9be4-4ec75685290f`.
- Post-deploy smoke checks passed for homepage, blog index, published D1 article, health, blog sitemap, News, and sampled former holds. Former holds now return 404 with `no-store` and `noindex, nofollow`.
- Fresh pre-cleanup manifest: `dryrun/seo-reconciliation/seo-reconciliation-20261127T180908Z-c409b9e5/`; all 729 probes succeeded with zero D1 writes and zero GSC API calls. Decisions: 725 queue-removal candidates (681 GSC-removal candidates and 44 queue-only), 4 protected published collisions, 0 holds. Checksums and independent invariants passed.
- User explicitly approved deletion of exactly those 725 stale `pending_indexing` rows after a full remote D1 SQL export. Full export: `d1-full-before-queue-cleanup-20261127T181257Z.sql`, 474 MB, SHA-256 `aa60f94e2abebdbca3e46554aef6122114237760bdae79ec19256eee95e9e7d3`.
- Cleanup generator added at `scripts/phase1_queue_cleanup_sql.py`; generated SQL SHA-256 `5b64a8f900205048d3e93d1e16b7202c9221945313a4ad9b29edd59203c3fbc0`. The first import rejected the unsupported explicit transaction wrapper before any change; the retry used one atomic DELETE and D1 reported exactly 725 rows written.
- Post-cleanup `pending_indexing` total: 16,678; sampled deleted IDs are absent. Homepage, health, protected published collision, and deleted 404 URL smoke checks passed.
- Post-cleanup manifest: `dryrun/seo-reconciliation/seo-reconciliation-20261127T181652Z-cdcd676d/`; only 4 protected published collisions remain, with 0 cleanup candidates and 0 holds. Checksums and independent invariants passed.
- No GSC removal request, D1 content mutation, production R2 write, further cron change, or publishing resumption was performed. GSC removals require separate explicit approval. The later Phase 2 scoped commits are recorded below and did not deploy or push.
- **28 November 2026 — indexed-URL safety hold:** user instructed not to delete casually because affected URLs are already indexed. The 725 deleted rows were only `pending_indexing` bookkeeping rows; `posts_meta`, `posts_content`, `generated_drafts`, and R2 objects were not deleted. All four published/draft collisions were preserved. GSC removals are cancelled/on hold. Production restoration, deletion, GSC removal, deindexing, deployment, or rollback remains prohibited without a fresh explicit decision; non-destructive local Phase 2 and Phase 3 control-plane work may continue within explicit approval scope under the no-DELETE/no-`noindex` instruction.
- Full pre-cleanup D1 export remains available at `dryrun/seo-reconciliation/seo-reconciliation-20261127T180908Z-c409b9e5/d1-full-before-queue-cleanup-20261127T181257Z.sql` (474 MB, SHA-256 `aa60f94e2abebdbca3e46554aef6122114237760bdae79ec19256eee95e9e7d3`). No GSC removal request has been submitted.
- **28 November 2026 — Phase 2 canonical-source audit:** `web/` is confirmed canonical and matched production before the local health-only edit. Root HEAD is `9cafc0a`; nested `web/` HEAD is `7bce0f4a237642e69614c66d4ae86b6eba92edf1`; the nested repository has 613 uncommitted changes, including pre-existing unrelated work. Nothing was reset, cleaned, or deleted.
- Root `package.json` now delegates site commands and build-metadata tests to pinned `web/`; root `wrangler.jsonc` is a non-destructive compatibility mirror using `web/src/worker-entry.js`, `web/dist`, and only `0 * * * *`. Four legacy root cron expressions remain disabled as comments.
- Added `web/scripts/generate_build_meta.mjs`; generated `web/src/build-meta.js` is ignored and recreated by prebuild/pretest. `/api/health` now exposes build ID, source SHA-256, Git commit, and dirty state. Current local build ID: `7bce0f4a2376-dirty-5e4787244206`; source fingerprint: `5e47872442064d1ce4412e79a55464442b069ec095b460fad683b4a86d609264`.
- Canonical Worker syntax checks pass; root-delegated publication tests pass 22/22; root Wrangler dry-run reads 20,551 assets, exposes expected D1/R2/AI/Assets bindings, and exits before upload. Artifact: `dryrun/p2-root-wrangler-buildmeta-20261128/`.
- No deployment, push, file deletion, D1 mutation, R2 write, GSC request, or `noindex` change was performed.

### Phase 2 scoped commit — 28 November 2026
- Canonical commit `3c95a0c6d3726d8760a7f81a72cb78e67b5c3383`: generated build metadata, `/api/health` provenance fields, self-contained metadata tests, ignored generated file, and one canonical cron.
- Root commit `712d2c84bb433e9ef6405bd239201a3ef527aa30`: `.gitmodules`, gitlink `web` pinned to `3c95a0c`, root command delegation, and Wrangler compatibility mirror.
- Fresh local clone: `dryrun/p2-clean-root-20261128-712d2c8/`; pinned submodule verified; metadata tests pass 2/2; clean build ID `3c95a0c6d372-clean-d154b07806e9`; source SHA-256 `d154b07806e9937e692741c4df586c63de7cac4435d8b2172ac2f2e8b041c060`.
- Clean build: 10,105 pages; static sitemap counts 19 static, 7,497 blog, 500 city, 10 pillar, and 4,952 tag. The 17,820 live blog-sitemap URLs are Worker/D1-generated and remain a separate parity gate.
- Clean-root Wrangler dry-run: 20,535 assets, expected D1/R2/AI/Assets bindings, exit before upload. The pre-existing hard-coded admin variable remains in the committed baseline; its working-tree cleanup is unstaged and outside Phase 2 scope.
- No push or deployment. Before any future push, publish canonical `0d2da74` before the root gitlink `4246dec`; Phase 2 baseline `3c95a0c` remains its ancestor. Full production-equivalent source parity and fresh dependency installation remain pending.

### Phase 3 Core Offer audit and matrix — 28 November 2026
- Added local read-only auditor `scripts/audit_offer_surfaces.py`; authoritative evidence is `dryrun/p3-offer-audit-20261128-v4.json` and `.md`.
- Audit v4 reports 1,879 critical source candidates, 7,497 posts scanned, and 6,103 posts with findings. The count is a candidate set, not a confirmed-contradiction total.
- Corrected v3's missed standalone `Minimum 3 bulan` pattern; `services.json` contains three first-party contract candidates.
- Added `scripts/build_offer_remediation_matrix.py`; matrix v3 is `dryrun/p3-offer-remediation-matrix-20261128-v3.json` and `.md`.
- Matrix validation passed for 570 unique surfaces: 260 non-paid city/service surfaces, 125 paid-ads city surfaces, 120 price-landing URLs, 10 pillars, five paid-ads core pages, five other core services, five core commercial/legal surfaces, two LLM feeds, and supporting components/data/scripts.
- Complete article review manifests contain 3,059 legacy-package candidates, seven included-ad-spend candidates, 112 three-month-contract candidates, and 179 phone-format candidates. No article is marked for automatic replacement.
- Read-only live checks confirm mixed old/new commercial copy on the Facebook price landing, `www` canonical/entity data on the homepage, stale contact schema pricing, and old fees/contract/phone claims in both LLM feeds.
- Every matrix row is gated. Paid-ads core and city service surfaces follow inquiry-only policy; price-landing pages remain the public-price surface. UI, Worker/deployment, and article replacement each require separate approval.
- No file deletion, `noindex` change, production mutation, D1/R2 write, GSC request, deployment, or push was performed during the Phase 3 audit. The later approved local commits are recorded below.

### Phase 3 Core Offer source contract — 28 November 2026
- Added `web/src/data/offer.schema.json` and `scripts/validate_offer_contract.py`; the validator is read-only, standard-library-only, and performs no production calls or site-data writes.
- Added `scripts/test_offer_contract.py`; Python compilation and all 18 regression tests pass. Tests cover schema errors, approved fee/display-label drift, duplicate keys, forbidden claims, bundle invariants, malformed input, and `services.json` comparison.
- Canonical validation passes: `dryrun/p3-offer-contract-validation-20261128.json`. `offer.json` SHA-256 is `d68298d741dcb2c221da684ee409e87ce784caaf5a6403acdf95a9f3295e8bfc`; schema SHA-256 is `af796d5902134f0038588a795100a39346ab6c78bdfc1b3bb3ec009b9ce55ba7`.
- Read-only service comparison fails as expected: `dryrun/p3-offer-services-drift-20261128.json`. Confirmed source drift comprises three first-party three-month-contract candidates plus two landing-page tiers not present in the canonical contract (`Funnel Multi-Page`, `Custom Web App`).
- Comparison warnings: seven malformed-phone candidates and no public `services.json` entries for canonical SEO or Buzzer Live retainers. These are not auto-fix instructions.
- False-positive controls pass: `tidak termasuk ad spend` is accepted, and approved Digital Marketing bundle cards are not reported as retainer drift.
- `offer.json` and `offer.schema.json` are committed in nested `web/` commit `0d2da74`; validator, tests, and evidence are committed in root `4246dec`. No UI, Worker, article, D1/R2, GSC, deployment, push, deletion, or `noindex` change occurred.

### Phase 3 fail-closed safe gate — 28 November 2026
- Added `scripts/build_offer_safe_gate.py`, `scripts/test_offer_safe_gate.py`, and retained artifacts `dryrun/p3-safe-gate-20261128.json` and `.md`.
- Safe-gate regression tests pass 11/11; combined Phase 3 contract/safe-gate tests pass 29/29.
- Manifest validates 570 unique surfaces and refines 12 overly broad gates: 538 UI/copy/schema, four business+UI/data, three generator-data, 11 local-script-preparation, 10 read-only manual review, two Worker/deployment, one content-replacement, and one commit approval.
- Pending business decisions are explicit: three minimum-three-month answers, two landing-page tiers absent from the canonical contract, seven malformed-phone candidates, and whether missing SEO/Buzzer Live public cards are intentional.
- Every surface retains `deletion: false` and `noindex_change: false`. No production call, site-data write, generator execution, UI/Worker/content change, push, or deployment occurred while building the manifest. The subsequently approved local commits are recorded below.

### Phase 3 approved local commits — 28 November 2026
- User approved local commits only; no push or deployment was approved.
- Nested `web/` commit `0d2da7481e5293a38d3fea727c2f4dfc012bd1ed` adds only `src/data/offer.json` and `src/data/offer.schema.json`.
- Root commit `4246dec79b8024dd88bfaa11ec438da6c97b547b` records 26 Phase 3 files plus the `web` gitlink: six scripts, 18 retained artifacts, two trackers, and the pointer.
- Verification passed before commit: six Python compilations, 29/29 regression tests, 10 JSON artifact parses, canonical offer validation, credential-pattern checks, and scoped `git diff --check`.
- Audit Markdown differs only by trailing-whitespace normalization; `clean_snippet()` now strips trailing whitespace after truncation. No evidence text, article, row, draft, R2 object, or tracking record was deleted.
- No `noindex`, UI, Worker, D1/R2, GSC, production, push, or deployment change occurred. Business/UI/data, Worker/deployment, content-replacement, generator execution, and production gates remain pending.

### Phase 4 read-only preflight — 28 November 2026
- Historical read-only preflight; no Phase 4 implementation had been approved or performed at that time. P4-A through P4-F were subsequently implemented and verified locally; see the implementation records below and `SEO-AUTOMATION-REMEDIATION-PLAN.md` §4.5–§4.6. Timestamped plan/recap backups were created before each record.
- Corrected route inventory: 434 Astro pages, 380 city pages (250 service-city + 130 View Live city), five View Live platform indexes, 10 pillars, 13 service roots, and 26 other pages. The old 395-city pattern included five platform indexes and 10 pillars; `sitemap-city.xml` has 385 URLs because it includes the five platform indexes.
- Confirmed source defects: 88 LocalSchema `pageUrl` mismatches, 75 breadcrumb mismatches, 10 duplicate-FAQ source pages, nine legacy pillar `LocalSchema` calls, missing `/order/` FAQ/Breadcrumb/Service schema, and duplicate `faq`/`service` Layout props on 135 View Live platform/city pages.
- City mismatch root causes are verified: 75 generated pages retain Google/Medan URLs and breadcrumbs; 13 copied pages retain another city's `pageUrl`. The root city generator does not rewrite those fields and targets root `src/` rather than canonical `web/src/`; generator ownership and execution remain gated.
- Homepage source still has a `www` canonical/owned JSON-LD host and malformed telephone; the research report still passes a relative canonical. Exact `https://www.beriklan.co.id` source literals total 6,161 across 159 files, but article content makes this a candidate set rather than a defect total.
- Stale range `Rp 12.000 - Rp 175.000` occurs 262 times in 132 files. View Live has separate visible pricing, so schema omission/replacement and visible-price changes require separate decisions.
- Stale `dist/` baseline: 558 non-blog HTML pages, 417 FAQPage nodes, 10 duplicate-FAQ pages, 252 LocalBusiness nodes, 88 path mismatches, and 251 stale LocalBusiness price ranges. This is not a fresh D2/D4 build.
- Sitemaps have no intra-file duplicate `<loc>`, foreign host, or XML parse failure, but 7,512 cross-file duplicate URLs exist. Landing Page appears only in legacy `page-sitemap.xml`, not in an active index child. Index freshness is build-time rather than child-derived.
- News has one `news:publication_date`, zero `news:publicationDate`, and two empty/error standard-sitemap responses. All 7,497 local post dates are valid for the current formatter.
- Six separate approval batches were defined at preflight: P4-A News, P4-B city schema, P4-C FAQ/page schema, P4-D View Live source, P4-E sitemaps/validators, and P4-F canonical/contact/content. None was approved at preflight. P4-A through P4-D were implemented locally at the first checkpoint; P4-E/P4-F and fresh validation were subsequently completed in the record below.
- Only `dryrun/p4_preflight_scan.py`, the two tracker records, and their timestamped backups were created or changed during preflight. No production source, Worker behavior, schema output, sitemap, UI, D1/R2/GSC state, cron, build output, deployment, indexing state, deletion, redirect, or `noindex` behavior changed. No build, generator execution, staging, commit, push, deployment, rollback, or production mutation occurred.

### Phase 4 P4-A through P4-D local implementation — 28 November 2026
- **Status:** P4-A News, P4-B city schema, P4-C FAQ/page schema, and P4-D View Live source repairs are complete and verified locally. At this checkpoint, P4-E/P4-F, fresh-build/rendered validation, and every production action remained gated; P4-E/P4-F and local validation were subsequently completed as recorded below. Full details and hashes for this checkpoint are in `SEO-AUTOMATION-REMEDIATION-PLAN.md` §4.5; subsequent status is in §4.6.
- **Backups:** `SEO-AUTOMATION-REMEDIATION-PLAN.md.bak-p4-abcd-20261128-205324` and `REKAP-COID.md.bak-p4-abcd-20261128-205324`.
- **P4-A:** Worker News source now emits `news:publicationDate`; namespace, required elements, draft exclusion, empty/error behavior, and UTC dates are covered by regression tests. Source scan finds zero legacy tags, one valid tag, 7,497 valid dates, and zero invalid dates.
- **P4-B:** Exactly 88 service-city files changed, with every changed line limited to `pageUrl` or `breadcrumbs`; 75 breadcrumb defects were corrected. Current source has 261 LocalSchema pages and zero `pageUrl`/final-breadcrumb mismatches. `web/scripts/validate_local_schema.py` is wired into the build, and root `scripts/gen_missing_city_pages.py` now targets `web/src` and rewrites schema routes. No generator or fresh build was run at the P4-A–P4-D checkpoint.
- **P4-C:** Nine service roots plus Landing Page now use one combined FAQPage source through `PAASection`; Order uses one shared FAQ data source for visible content and FAQ/Breadcrumb/Service schema; nine pillars use the current LocalSchema API. Archive diffs preserve visible FAQ text and markup apart from Order's text-preserving data refactor. All 10 pillars satisfy the current source contract, and the duplicate-FAQ source scan is zero.
- **P4-D:** All 135 View Live platform/city files have one `faq`, one `service`, and one `breadcrumb`. Archive-exact comparison confirms 135 duplicate removals of each duplicated prop and 805 owned `www` URL normalizations. Canonical, Service URL, and final breadcrumb match the route on 135/135 files.
- **Shared schema price range:** the generic `LocalSchema` price range was removed. The 130 View Live city schemas retain `Rp 12.000 - Rp 175.000`, and five platform indexes retain `Rp 25.000 - Rp 175.000`; route-level schema omission/replacement and visible-price changes remain explicitly deferred.
- **Validation:** 25/25 publication/News tests pass; 464 Astro files parse; four Python scripts parse; Worker Node syntax, generator route-rewrite isolation test, and scoped `git diff --check` pass. Source census: 434 pages, zero duplicate Layout schema-prop pages, zero potential duplicate-FAQ source files, complete Order props, and 10/10 current-contract pillars.
- **Not performed at the P4-A–P4-D checkpoint:** full build, `astro check`, generator execution, fresh-dist validation, staging, commit, push, deployment, rollback, D1/R2/GSC/article/cron mutation, deletion, redirects, or `noindex` changes. Fresh build and rendered validation were subsequently completed in the P4-E/P4-F record below; `astro check` was also executed and exposed unrelated diagnostics. Generator execution and all production actions remain gated.

### Phase 4 P4-E/P4-F exact staged-tree validation and local commit — 28 November 2026
- **Status:** P4-E sitemap freshness/validation and P4-F canonical/contact/generator cleanup are complete and verified locally. The exact staged tree passed all focused gates, the full build, and both rendered validators. Nested `web/` commit `5555db25ccaba0a170538d03c580eeaf7e750438` contains 267 Phase 4 files; the root commit containing this record pins that gitlink and the Phase 4 root scripts. Push, deployment, and production mutation remain gated. Full details are in `SEO-AUTOMATION-REMEDIATION-PLAN.md` §4.6.
- **Backups:** `dryrun/p4ef-web-sources-before-20261128-215512.tar.gz`, `dryrun/p4ef-root-sources-before-20261128-215512.tar.gz`, `SEO-AUTOMATION-REMEDIATION-PLAN.md.bak-p4ef-20261128-222908`, and `REKAP-COID.md.bak-p4ef-20261128-222908`.
- **P4-E:** Landing Page is in the active services sitemap; index freshness is child-derived; the dynamic Worker blog sitemap deduplicates committed/published slugs; the build now fails closed on sitemap count, duplicate, host, built-page, freshness, required-child, alias, Landing Page, and legacy-endpoint defects.
- **P4-F:** homepage canonical/owned entity URLs and telephone, research canonical, Order contact copy, Worker D1 contact normalization, LLM/email copy, and both root/`web/` generator copies now follow the approved apex/E.164/no-minimum-contract contracts. R2 fallback sanitation is excluded. No mass article rewrite or broad `www` replacement occurred.
- **Fresh build:** 10,105 pages; rendered validator passes 541 non-blog pages, 541 canonicals, 252 LocalBusiness nodes, 1,585 telephone nodes, and 408 FAQPage nodes. Sitemap validator passes eight static children plus dynamic News, 10,097 total/unique URLs, eight freshness checks, 11 service URLs, one active Landing Page occurrence, and zero active legacy-endpoint references.
- **Rendered spot checks:** homepage canonical `https://beriklan.co.id/`; research canonical `https://beriklan.co.id/riset/laporan-industri-iklan-digital-indonesia-2026/`; Order canonical `https://beriklan.co.id/order/`; View Live canonical `https://beriklan.co.id/jasa-view-live/`; Landing Page canonical `https://beriklan.co.id/jasa-pembuatan-landing-page/`; homepage business telephone nodes `+62811919328`.
- **Regressions:** 2/2 build-meta tests, 11/11 source-policy/Worker Node tests, 7/7 rendered-schema tests, 16/16 `OfferContractTests`, and 10/10 sitemap tests pass. Worker Node syntax and scoped diff checks pass. The full legacy offer suite is not the Phase 4 gate; `ServicesComparisonTests` retains pre-existing failures against committed HEAD web data.
- **`astro check`:** the existing 0.9.12 binary was run against isolated clean-HEAD and staged trees without manifest/lockfile changes. Clean HEAD reports 606 errors; the staged tree reports 595, with zero added file/error-code diagnostics and 11 removed. The remaining 595 diagnostics are pre-existing and remain a separate backlog.
- **Commit boundary:** the web commit contains only the validated Phase 4 index. The root commit contains the seven Phase 4 root scripts, the web gitlink, and Phase 4-only tracker records; unrelated D2/D4, visual, dependency, AdSense, Google Ads, reveal-animation, and R2 work remains uncommitted.
- **Not performed:** city/article generator execution, visible city-page/UI copy rewrite, View Live route-level price treatment, broad article-host cleanup, R2 fallback sanitation, push, deployment, rollback, D1/R2/GSC/article/cron mutation, deletion, redirects, or `noindex` changes.

### Audit baseline
- `posts_meta`: 17,630; pending indexing: 12,762 at audit time (fresh pending count is 12,763); publishing cap: 15/day.
- Seven-day cron timeouts: 254/1,199 runs (approximately 21.2%).
- Latest 28-day tracked GSC result: 21,860 impressions and 10 clicks across properties.
- co.id result: 3 clicks from 20,595 impressions.
- 106 draft URLs were found in `pending_indexing` at audit time; the fresh evidence export contains 107 (delta +1), and 82 were already submitted to GSC.
- 944 Google-related rows were classified as TikTok.
- Five of 50 inspected Google/Facebook city pages had mismatched LocalBusiness URLs.
- Live static pages still contradict the approved Core Offer.
- Phase 2 pinned `web/` at `0d2da74`; the Phase 4 root commit pins `5555db25ccaba0a170538d03c580eeaf7e750438`. Full production-equivalent reproduction remains pending because earlier mixed Worker/content/config changes are intentionally outside the scoped commits.

### Socio.my control-plane review

Detailed adaptation: `SEO-AUTOMATION-REMEDIATION-PLAN.md` → **Socio.my SEO control-plane adaptation**.

**Verdict:** adapt the monitoring-and-control architecture, not the SMM content model, host-specific code, or current results. The review was read-only; no socio.my or beriklan.co.id production system was changed.

- Reuse: snapshot-only unified reporting with provenance/freshness, live-sitemap URL Inspection rotation, root-cause indexing-lag buckets, per-slug publish gates and quarantine, uniqueness checks, internal-link meshes, JSON-LD/sitemap/LLM/CWV validators, and runner locks/heartbeat/alerts.
- Improve before reuse: D1/live-sitemap authority, separate `unknown` from failures, truthful partial-failure status, fail-closed critical validators, transactional publication with post-deploy verification, full canonical-path checks, parameterized hosts, and unique cron/run identities.
- S0 evidence plane is complete locally. S1–S5 remain planned: publication integrity; technical validation; indexing diagnosis; content mesh/demand routing; controlled ramp.
- Automatic publishing-volume increases stay disabled until the remediation and approval gates pass.

### Remediation phases
- [x] Phase 0: Containment, fresh census, rollback evidence, and runtime skip verification.
- [x] S0: Read-only unified evidence plane, repeatability, contract validation, and checksum verification.
- [ ] Phase 1: Prevent unpublished drafts from being served as indexable or submitted. **Worker and missing-blog header hardening deployed; 725-row bookkeeping cleanup verified. Indexed-URL safety hold active; GSC removals cancelled/on hold; no production mutation or `noindex` change authorized.**
- [ ] Phase 2: Select one canonical source tree and unify build/Wrangler configuration. **Scoped checkpoint committed and clean-build verified; full production-source parity, fresh install, push, and deployment gates remain pending.**
- [ ] Phase 3: Align visible pages, schema, AEO, order flow, and generator prompts with the Core Offer. **Audit v4, 570-surface matrix v3, source contract, fail-closed safe gate, and approved local commits `0d2da74`/`4246dec` complete; 29 tests pass. Service drift is evidenced; business/UI, Worker, content, generator, and production approvals remain.**
- [ ] Phase 4: Repair Google News, city schema, duplicate FAQ schema, and sitemap freshness. **P4-A through P4-F are implemented, validated on the exact staged tree, and committed locally in `web/` as `5555db25ccaba0a170538d03c580eeaf7e750438`; the root commit pins that gitlink and the Phase 4 root scripts. News uses `news:publicationDate`; 88 city `pageUrl` and 75 breadcrumb defects are corrected; duplicate FAQ sources are consolidated; Order and 10 pillars have complete source schema; 135 View Live duplicate-prop pages are repaired with 805 owned `www` URLs normalized; active sitemaps contain Landing Page, use child-derived freshness, and pass duplicate/host/count/legacy checks; homepage/research canonicals and approved D1 contact/generator contracts are corrected. Fresh build passes 10,105 pages; rendered validators pass 541 canonicals, 252 LocalBusiness nodes, 1,585 telephone nodes, 408 FAQPage nodes, and 10,097 unique sitemap URLs. Focused tests pass 2/2 build metadata, 11/11 source policy, 7/7 rendered schema, 16/16 offer contract, and 10/10 sitemap. `astro check` reports 595 pre-existing diagnostics versus 606 on clean HEAD, with zero added and 11 removed. View Live route-level price ranges, existing visible UI copy, city/article generator execution, R2 fallback sanitation, the separate type-remediation backlog, push, deployment, and production mutation remain gated.**
- [ ] Phase 5: Repair Google-to-TikTok classification, VPS acknowledgement ordering, and indexing queue coverage.
- [ ] Phase 6: Add unique cron identities, truthful partial-failure status, and D1 overload alerts.
- [ ] Phase 7: Add content-quality, metadata, offer, and originality gates before publication.
- [ ] Phase 8: Complete WhatsApp attribution and connect organic traffic to qualified leads.
- [ ] Cross-cutting S0–S5: Implement the improved socio.my-style control plane only after its phase dependencies and approval gates pass.

### Mandatory approval gates
- Explicit approval before any production mutation.
- Explicit approval before D1 content replacement or deletion.
- Explicit approval before deployment or cron changes.
- Explicit approval before UI copy, price, FAQ, CTA, schema, canonical, H1, or layout changes.
- Explicit approval before Worker/LLM-feed changes.
- Explicit approval before deindexing/consolidating existing URLs.
- Explicit approval before resuming programmatic publishing at scale.
- Explicit approval before enabling S0–S5 control-plane jobs, automatic halt recovery, or any production write from the unified report.

### Definition of done
Zero draft indexing incidents; reproducible production; one consistent Core Offer; valid News/city/FAQ/canonical/contact data; correct classification and queue coverage; reliable cron monitoring; quality-gated new content; attributable qualified organic WhatsApp leads; and a provenance-aware SEO control plane with truthful failure semantics and no automatic volume increase before approval.

---

**Maintainer:** Beriklan Digital Agency + Codex AI
**Versi:** 1.24 — Phase 4 P4-A through P4-F validated on the exact staged tree and committed locally as web `5555db25ccaba0a170538d03c580eeaf7e750438` plus the scoped root commit; fresh build passes 10,105 pages, rendered validators pass 541 canonicals/252 LocalBusiness/1,585 telephone/408 FAQPage nodes and 10,097 unique sitemap URLs; focused tests pass 2/2 build metadata, 11/11 source policy, 7/7 rendered schema, 16/16 offer contract, and 10/10 sitemap; `astro check` reports 595 pre-existing diagnostics versus 606 on clean HEAD, with zero added and 11 removed; View Live route-level price treatment, existing visible UI copy, generator execution, R2 fallback sanitation, type-remediation backlog, push, deployment, and production mutation remain gated; unrelated D2/D4 and other local work remains uncommitted; indexed-URL safety hold remains active with no DELETE or noindex changes
