# Core Offer Remediation Matrix

- Generated: `2026-11-27T20:17:06.274652Z`
- Audit evidence: `/Volumes/miniex/Users/maabook/web-project/beriklan.co.id/dryrun/p3-offer-audit-20261128-v3.json`
- Audit SHA-256: `0601cd10eb994259f1079a5db49199d46f888f734b971fc3dd3faf571b2ff61c`
- Offer source SHA-256: `d68298d741dcb2c221da684ee409e87ce784caaf5a6403acdf95a9f3295e8bfc`
- Page/source surfaces: 313
- Expanded URLs: 313
- Safety: no deletion, no `noindex` change, no production call, and no automatic article replacement.

## Gate summary

| Gate | Surfaces |
| --- | --- |
| local_nonvisual | 1 |
| local_nonvisual_then_publish_approval | 11 |
| manual_review | 12 |
| source_contract_or_content_approval | 3 |
| ui_copy_approval | 284 |
| worker_deploy_approval | 2 |

## Family summary

| Family | Surfaces | Expanded URLs | Critical candidates | Default gate |
| --- | --- | --- | --- | --- |
| city_service | 130 | 130 | 355 | ui_copy_approval |
| components | 5 | 5 | 1 | ui_copy_approval |
| core_commercial | 4 | 4 | 2 | ui_copy_approval |
| core_service | 5 | 5 | 25 | ui_copy_approval |
| data | 3 | 3 | 5736 | source_contract_or_content_approval |
| generator_scripts | 11 | 11 | 14 | local_nonvisual_then_publish_approval |
| offer_source | 1 | 1 | 0 | local_nonvisual |
| other | 12 | 12 | 0 | manual_review |
| paid_ads_city | 125 | 125 | 975 | ui_copy_approval |
| paid_ads_core | 5 | 5 | 21 | ui_copy_approval |
| pillar | 10 | 10 | 33 | ui_copy_approval |
| worker | 2 | 2 | 6 | worker_deploy_approval |

## High-risk named surfaces

| Route/source | File | Critical candidates | Gate |
| --- | --- | --- | --- |
| / | src/pages/index.astro | 0 | ui_copy_approval |
| /kontak/ | src/pages/kontak.astro | 1 | ui_copy_approval |
| /order/ | src/pages/order.astro | 0 | ui_copy_approval |
| /terms-of-service/ | src/pages/terms-of-service.astro | 1 | ui_copy_approval |
| /llms.txt | src/worker-entry.js | 3 | worker_deploy_approval |
| /llms-full.txt | src/worker-entry.js | 3 | worker_deploy_approval |
| source:src/components/AuditTool.svelte | src/components/AuditTool.svelte | 0 | ui_copy_approval |
| source:src/components/Services.astro | src/components/Services.astro | 0 | ui_copy_approval |
| source:src/data/services.json | src/data/services.json | 0 | source_contract_or_content_approval |
| source:src/data/city-content.json | src/data/city-content.json | 18 | source_contract_or_content_approval |
| source:src/data/posts.json | src/data/posts.json | 5718 | source_contract_or_content_approval |

## Page-level route inventory

| Route | Family | Critical candidates | Gate |
| --- | --- | --- | --- |
| /blog/ | other | 0 | manual_review |
| /disclaimer/ | other | 0 | manual_review |
| /gsc-dashboard/ | other | 0 | manual_review |
| / | core_commercial | 0 | ui_copy_approval |
| /jasa-digital-marketing/aceh/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/bali/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/bandung/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/batam/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/bekasi/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/bogor/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/cimahi/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/denpasar/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/depok/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/jakarta/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/jogja/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/lampung/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/lombok/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/makassar/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/malang/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/medan/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/padang/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/palembang/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/pilar/ | pillar | 4 | ui_copy_approval |
| /jasa-digital-marketing/pontianak/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/semarang/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/sidoarjo/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/solo/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/surabaya/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/tangerang/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/yogyakarta/ | city_service | 3 | ui_copy_approval |
| /jasa-digital-marketing/ | core_service | 3 | ui_copy_approval |
| /jasa-iklan-facebook/aceh/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/bali/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/bandung/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/batam/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/bekasi/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/bogor/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/cimahi/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/denpasar/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/depok/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/jakarta/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/jogja/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/lampung/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/lombok/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/makassar/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/malang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/medan/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/padang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/palembang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/pilar/ | pillar | 2 | ui_copy_approval |
| /jasa-iklan-facebook/pontianak/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/semarang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/sidoarjo/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/solo/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/surabaya/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/tangerang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/yogyakarta/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-facebook/ | paid_ads_core | 5 | ui_copy_approval |
| /jasa-iklan-google/aceh/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/bali/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/bandung/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/batam/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/bekasi/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/bogor/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/cimahi/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/denpasar/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/depok/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/jakarta/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/jogja/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/lampung/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/lombok/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/makassar/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/malang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/medan/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/padang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/palembang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/pilar/ | pillar | 6 | ui_copy_approval |
| /jasa-iklan-google/pontianak/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/semarang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/sidoarjo/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/solo/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/surabaya/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/tangerang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/yogyakarta/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-google/ | paid_ads_core | 0 | ui_copy_approval |
| /jasa-iklan-instagram/aceh/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/bali/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/bandung/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/batam/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/bekasi/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/bogor/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/cimahi/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/denpasar/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/depok/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/jakarta/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/jogja/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/lampung/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/lombok/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/makassar/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/malang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/medan/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/padang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/palembang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/pilar/ | pillar | 4 | ui_copy_approval |
| /jasa-iklan-instagram/pontianak/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/semarang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/sidoarjo/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/solo/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/surabaya/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/tangerang/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/yogyakarta/ | paid_ads_city | 6 | ui_copy_approval |
| /jasa-iklan-instagram/ | paid_ads_core | 2 | ui_copy_approval |
| /jasa-iklan-tiktok/aceh/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/bali/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/bandung/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/batam/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/bekasi/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/bogor/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/cimahi/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/denpasar/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/depok/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/jakarta/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/jogja/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/lampung/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/lombok/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/makassar/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/malang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/medan/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/padang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/palembang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/pilar/ | pillar | 3 | ui_copy_approval |
| /jasa-iklan-tiktok/pontianak/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/semarang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/sidoarjo/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/solo/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/surabaya/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/tangerang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/yogyakarta/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-tiktok/ | paid_ads_core | 10 | ui_copy_approval |
| /jasa-iklan-youtube/aceh/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/bali/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/bandung/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/batam/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/bekasi/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/bogor/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/cimahi/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/denpasar/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/depok/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/jakarta/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/jogja/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/lampung/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/lombok/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/makassar/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/malang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/medan/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/padang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/palembang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/pilar/ | pillar | 5 | ui_copy_approval |
| /jasa-iklan-youtube/pontianak/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/semarang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/sidoarjo/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/solo/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/surabaya/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/tangerang/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/yogyakarta/ | paid_ads_city | 9 | ui_copy_approval |
| /jasa-iklan-youtube/ | paid_ads_core | 4 | ui_copy_approval |
| /jasa-kelola-instagram/aceh/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/bali/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/bandung/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/batam/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/bekasi/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/bogor/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/cimahi/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/denpasar/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/depok/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/jakarta/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/jogja/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/lampung/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/lombok/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/makassar/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/malang/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/medan/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/padang/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/palembang/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/pilar/ | pillar | 2 | ui_copy_approval |
| /jasa-kelola-instagram/pontianak/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/semarang/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/sidoarjo/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/solo/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/surabaya/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/tangerang/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/yogyakarta/ | city_service | 5 | ui_copy_approval |
| /jasa-kelola-instagram/ | core_service | 12 | ui_copy_approval |
| /jasa-kelola-tiktok/aceh/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/bali/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/bandung/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/batam/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/bekasi/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/bogor/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/cimahi/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/denpasar/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/depok/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/jakarta/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/jogja/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/lampung/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/lombok/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/makassar/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/malang/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/medan/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/padang/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/palembang/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/pilar/ | pillar | 2 | ui_copy_approval |
| /jasa-kelola-tiktok/pontianak/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/semarang/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/sidoarjo/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/solo/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/surabaya/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/tangerang/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/yogyakarta/ | city_service | 3 | ui_copy_approval |
| /jasa-kelola-tiktok/ | core_service | 6 | ui_copy_approval |
| /jasa-pembuatan-landing-page/aceh/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/bali/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/bandung/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/batam/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/bekasi/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/bogor/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/cimahi/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/denpasar/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/depok/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/jakarta/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/jogja/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/lampung/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/lombok/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/makassar/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/malang/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/medan/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/padang/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/palembang/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/pilar/ | pillar | 3 | ui_copy_approval |
| /jasa-pembuatan-landing-page/pontianak/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/semarang/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/sidoarjo/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/solo/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/surabaya/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/tangerang/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/yogyakarta/ | city_service | 0 | ui_copy_approval |
| /jasa-pembuatan-landing-page/ | core_service | 4 | ui_copy_approval |
| /jasa-pembuatan-website/aceh/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/bali/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/bandung/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/batam/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/bekasi/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/bogor/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/cimahi/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/denpasar/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/depok/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/jakarta/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/jogja/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/lampung/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/lombok/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/makassar/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/malang/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/medan/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/padang/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/palembang/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/pilar/ | pillar | 2 | ui_copy_approval |
| /jasa-pembuatan-website/pontianak/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/semarang/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/sidoarjo/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/solo/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/surabaya/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/tangerang/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/yogyakarta/ | city_service | 3 | ui_copy_approval |
| /jasa-pembuatan-website/ | core_service | 0 | ui_copy_approval |
| /jasa-view-live/instagram/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/ | city_service | 1 | ui_copy_approval |
| /kalkulator-budget-iklan/ | other | 0 | manual_review |
| /kalkulator-roas/ | other | 0 | manual_review |
| /kalkulator-roi/ | other | 0 | manual_review |
| /klien/ | other | 0 | manual_review |
| /kontak/ | core_commercial | 1 | ui_copy_approval |
| /metodologi/ | other | 0 | manual_review |
| /order/ | core_commercial | 0 | ui_copy_approval |
| /press/ | other | 0 | manual_review |
| /privacy-policy/ | other | 0 | manual_review |
| /tentang-kami/ | other | 0 | manual_review |
| /terms-of-service/ | core_commercial | 1 | ui_copy_approval |
| /llms.txt | worker | 3 | worker_deploy_approval |
| /llms-full.txt | worker | 3 | worker_deploy_approval |

## Article corpus review manifest

The JSON artifact contains complete slug lists for each candidate pattern. These are review candidates, not confirmed first-party contradictions.

| Pattern | Entries | Matches |
| --- | --- | --- |
| legacy_package | 3059 | 5659 |
| included_ad_spend | 7 | 7 |
| three_month_contract | 75 | 75 |
| placeholder_phone | 179 | 181 |

### Bounded article samples

- **legacy_package** — `berapa-biaya-jasa-iklan-instagram-jasa-profesional-di-medan`: <table><thead><tr><th>Paket</th><th>Fee / bulan</th></tr></thead><tbody><tr><td>Standart</td><td>Rp 1.750.000</td></tr><tr><td>Business</td><td>Rp 3.750.000</td></tr></tbody></table><p>Setiap paket mencakup <
- **legacy_package** — `berapa-biaya-jasa-iklan-instagram-jasa-profesional-di-makassar`: <table><thead><tr><th>Paket</th><th>Fee / bulan</th></tr></thead><tbody><tr><td>Standart</td><td>Rp 1.750.000</td></tr><tr><td>Business</td><td>Rp 3.750.000</td></tr></tbody></table><p>Setiap paket mencakup <
- **legacy_package** — `berapa-biaya-jasa-iklan-instagram-jasa-profesional-di-denpasar`: <table><thead><tr><th>Paket</th><th>Fee / bulan</th></tr></thead><tbody><tr><td>Standart</td><td>Rp 1.750.000</td></tr><tr><td>Business</td><td>Rp 3.750.000</td></tr></tbody></table><p>Setiap paket mencakup <
- **included_ad_spend** — `creative-digital-marketing-makassar`: en media sosial dan iklan lokal berkisar Rp 3.500.000 – Rp 7.000.000 per bulan (termasuk ad spend Rp 2.000.000). Proyek SEO teknis dan konten *evergreen* dimulai dari Rp 5.000.000 sekali kerja + retensi bulanan Rp 2.5
- **included_ad_spend** — `digital-consultant-solo`: 00.000 per bulan tergantung cakupan layanan (strategi saja atau full management termasuk ad spend). Budget iklan terpisah dari fee konsultan, biasanya dimulai minimal Rp 500.000/hari untuk kampanye lokal yang kompetit
- **included_ad_spend** — `digital-marketing-agency-medan`: <p>Paket *starter* management media sosial + iklan bermula IDR 5–8 juta/bulan (termasuk ad spend IDR 3–5 juta). SEO teknis & konten berkisar IDR 7–15 juta/bulan kontrak minimal 6 bulan. Website *custom* WordPress ber
- **three_month_contract** — `bagaimana-jasa-iklan-facebook-di-bandung`: dia menerapkan model fee persentase dari ad spend atau fee tetap bulanan dengan kontrak minimal 3 bulan.</p> <h2>FAQ</h2> <h3>Berapa lama waktu yang dibutuhkan hingga iklan menghasilkan penjualan?</h3> <p>Fase pembelajaran
- **three_month_contract** — `iklan-facebook-berpengalaman-di-bandung`: dan kontrak kerjasamanya?</h3> <p>Pembayaran dapat dilakukan via transfer bank. Kontrak minimal 3 bulan untuk memastikan siklus optimasi berjalan utuh, dengan opsi perpanjangan bulanan berdasarkan evaluasi performa yang dis
- **three_month_contract** — `iklan-facebook-terbaik-di-bandung`: > <p>Pembayaran fee manajemen dilakukan di muka setiap bulan via transfer bank. Kontrak bersifat fleksibel minimal 3 bulan untuk memastikan siklus optimasi berjalan penuh, dengan kebijakan penghentian yang dapat diajukan sebelum periode tag
- **placeholder_phone** — `jasa-jasa-iklan-facebook-profesional-di-semarang`: entara kami mengurus akuisisi pelanggan. Hubungi kami melalui WhatsApp di nomor +62 811-919-328 untuk konsultasi dan penawaran paket yang sesuai dengan kebutuhan usaha Anda.</p>
- **placeholder_phone** — `iklan-facebook-fb-ads-di-yogyakarta`: via WhatsApp <a href="https://wa.me/62811919328" target="_blank" rel="noopener">+62 811-919-328</a> untuk diskusi kebutuhan iklan Anda. Layanan profesional tersedia di <a href="https://beriklan.co.id/jasa-iklan-face
- **placeholder_phone** — `jasa-iklan-facebook-di-semarang-berpengalaman`: WhatsApp di <a href="https://wa.me/62811919328" target="_blank" rel="noopener">+62 811-919-328</a> untuk konsultasi strategi tanpa biaya.</p> <p
