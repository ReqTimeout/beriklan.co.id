# Core Offer Remediation Matrix

- Generated: `2026-11-27T20:30:38.620542Z`
- Audit evidence: `/Volumes/miniex/Users/maabook/web-project/beriklan.co.id/dryrun/p3-offer-audit-20261128-v4.json`
- Audit SHA-256: `2b9349285ef6bfa6bd180dabe5d41e53f790aaf85999fd369372bbf10e1f4d49`
- Offer source SHA-256: `d68298d741dcb2c221da684ee409e87ce784caaf5a6403acdf95a9f3295e8bfc`
- Page/source surfaces: 565
- Expanded URLs: 565
- Safety: no deletion, no `noindex` change, no production call, and no automatic article replacement.

## Gate summary

| Gate | Surfaces |
| --- | --- |
| local_nonvisual | 1 |
| local_nonvisual_then_publish_approval | 11 |
| manual_review | 13 |
| source_contract_or_content_approval | 3 |
| ui_copy_approval | 535 |
| worker_deploy_approval | 2 |

## Family summary

| Family | Surfaces | Expanded URLs | Critical candidates | Default gate |
| --- | --- | --- | --- | --- |
| city_service | 260 | 260 | 785 | ui_copy_approval |
| components | 5 | 5 | 1 | ui_copy_approval |
| core_commercial | 5 | 5 | 2 | ui_copy_approval |
| core_service | 5 | 5 | 25 | ui_copy_approval |
| data | 3 | 3 | 5776 | source_contract_or_content_approval |
| generator_scripts | 11 | 11 | 22 | local_nonvisual_then_publish_approval |
| offer_source | 1 | 1 | 0 | local_nonvisual |
| other | 13 | 13 | 0 | manual_review |
| paid_ads_city | 125 | 125 | 975 | ui_copy_approval |
| paid_ads_core | 5 | 5 | 21 | ui_copy_approval |
| pillar | 10 | 10 | 33 | ui_copy_approval |
| price_landing | 120 | 120 | 360 | ui_copy_approval |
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
| source:src/data/services.json | src/data/services.json | 3 | source_contract_or_content_approval |
| source:src/data/city-content.json | src/data/city-content.json | 18 | source_contract_or_content_approval |
| source:src/data/posts.json | src/data/posts.json | 5755 | source_contract_or_content_approval |

## Page-level route inventory

| Route | Family | Critical candidates | Gate |
| --- | --- | --- | --- |
| /blog/ | other | 0 | manual_review |
| /disclaimer/ | other | 0 | manual_review |
| /gsc-dashboard/ | other | 0 | manual_review |
| /harga-iklan-facebook/bandung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/jakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/makassar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/medan/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/surabaya/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/bekasi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/bogor/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/depok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/jogja/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/semarang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/tangerang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/yogyakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/bali/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/denpasar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/malang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/palembang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/pontianak/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/solo/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/aceh/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/batam/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/cimahi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/lampung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/lombok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-facebook/padang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/bandung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/jakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/makassar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/medan/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/surabaya/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/bekasi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/bogor/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/depok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/jogja/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/semarang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/tangerang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/yogyakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/bali/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/denpasar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/malang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/palembang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/pontianak/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/solo/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/aceh/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/batam/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/cimahi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/lampung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/lombok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-google/padang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/bandung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/jakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/makassar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/medan/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/surabaya/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/bekasi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/bogor/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/depok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/jogja/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/semarang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/tangerang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/yogyakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/bali/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/denpasar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/malang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/palembang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/pontianak/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/solo/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/aceh/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/batam/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/cimahi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/lampung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/lombok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-instagram/padang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/bandung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/jakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/makassar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/medan/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/surabaya/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/bekasi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/bogor/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/depok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/jogja/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/semarang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/tangerang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/yogyakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/bali/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/denpasar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/malang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/palembang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/pontianak/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/solo/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/aceh/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/batam/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/cimahi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/lampung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/lombok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-tiktok/padang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/bandung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/jakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/makassar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/medan/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/surabaya/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/bekasi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/bogor/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/depok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/jogja/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/semarang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/tangerang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/yogyakarta/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/bali/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/denpasar/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/malang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/palembang/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/pontianak/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/solo/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/aceh/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/batam/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/cimahi/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/lampung/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/lombok/ | price_landing | 3 | ui_copy_approval |
| /harga-iklan-youtube/padang/ | price_landing | 3 | ui_copy_approval |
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
| /jasa-kelola-instagram/aceh/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/bali/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/bandung/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/batam/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/bekasi/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/bogor/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/cimahi/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/denpasar/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/depok/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/jakarta/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/jogja/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/lampung/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/lombok/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/makassar/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/malang/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/medan/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/padang/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/palembang/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/pilar/ | pillar | 2 | ui_copy_approval |
| /jasa-kelola-instagram/pontianak/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/semarang/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/sidoarjo/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/solo/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/surabaya/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/tangerang/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/yogyakarta/ | city_service | 11 | ui_copy_approval |
| /jasa-kelola-instagram/ | core_service | 12 | ui_copy_approval |
| /jasa-kelola-tiktok/aceh/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/bali/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/bandung/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/batam/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/bekasi/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/bogor/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/cimahi/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/denpasar/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/depok/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/jakarta/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/jogja/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/lampung/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/lombok/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/makassar/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/malang/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/medan/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/padang/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/palembang/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/pilar/ | pillar | 2 | ui_copy_approval |
| /jasa-kelola-tiktok/pontianak/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/semarang/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/sidoarjo/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/solo/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/surabaya/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/tangerang/ | city_service | 9 | ui_copy_approval |
| /jasa-kelola-tiktok/yogyakarta/ | city_service | 9 | ui_copy_approval |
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
| /jasa-view-live/ | core_commercial | 0 | ui_copy_approval |
| /jasa-view-live/instagram/balikpapan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/bandung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/banjarmasin/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/batam/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/bekasi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/bogor/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/cimahi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/denpasar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/depok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/jakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/jambi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/lampung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/makassar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/malang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/manado/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/medan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/padang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/palembang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/pekanbaru/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/pontianak/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/semarang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/sidoarjo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/solo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/surabaya/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/tangerang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/instagram/yogyakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/balikpapan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/bandung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/banjarmasin/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/batam/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/bekasi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/bogor/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/cimahi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/denpasar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/depok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/jakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/jambi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/lampung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/makassar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/malang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/manado/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/medan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/padang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/palembang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/pekanbaru/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/pontianak/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/semarang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/sidoarjo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/solo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/surabaya/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/tangerang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/shopee/yogyakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/balikpapan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/bandung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/banjarmasin/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/batam/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/bekasi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/bogor/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/cimahi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/denpasar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/depok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/jakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/jambi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/lampung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/makassar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/malang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/manado/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/medan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/padang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/palembang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/pekanbaru/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/pontianak/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/semarang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/sidoarjo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/solo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/surabaya/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/tangerang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/tiktok/yogyakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/balikpapan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/bandung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/banjarmasin/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/batam/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/bekasi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/bogor/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/cimahi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/denpasar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/depok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/jakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/jambi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/lampung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/makassar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/malang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/manado/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/medan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/padang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/palembang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/pekanbaru/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/pontianak/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/semarang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/sidoarjo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/solo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/surabaya/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/tangerang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/twitch/yogyakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/balikpapan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/bandung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/banjarmasin/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/batam/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/bekasi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/bogor/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/cimahi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/denpasar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/depok/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/jakarta/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/jambi/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/lampung/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/makassar/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/malang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/manado/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/medan/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/padang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/palembang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/pekanbaru/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/pontianak/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/semarang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/sidoarjo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/solo/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/surabaya/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/tangerang/ | city_service | 1 | ui_copy_approval |
| /jasa-view-live/youtube/yogyakarta/ | city_service | 1 | ui_copy_approval |
| /kalkulator-budget-iklan/ | other | 0 | manual_review |
| /kalkulator-roas/ | other | 0 | manual_review |
| /kalkulator-roi/ | other | 0 | manual_review |
| /klien/ | other | 0 | manual_review |
| /kontak/ | core_commercial | 1 | ui_copy_approval |
| /metodologi/ | other | 0 | manual_review |
| /order/ | core_commercial | 0 | ui_copy_approval |
| /press/ | other | 0 | manual_review |
| /privacy-policy/ | other | 0 | manual_review |
| /riset/laporan-industri-iklan-digital-indonesia-2026/ | other | 0 | manual_review |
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
| three_month_contract | 112 | 112 |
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
