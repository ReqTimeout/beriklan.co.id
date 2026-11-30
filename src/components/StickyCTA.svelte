<script>
    import { onMount } from 'svelte';
    import { MessageCircle, X, Phone, Mail, ArrowRight, LayoutGrid } from 'lucide-svelte';

    let visible = false;       // desktop panel: show after scroll 500
    let panelOpen = true;      // desktop panel state (start open)
    let unread = true;         // desktop launcher badge
    let rafId = null;
    let isMobile = false;

    // ========== M-BAR-01 · bottom pill dock (mobile only) ==========
    // Spec: wireframes/libs/COMPONENTS-MOBILE.md · token: DESIGN-TOKENS.md §9
    // 3 sel: [Beranda /] [Layanan → sheet] ┊ [Chat WA → wa.me]
    let dockReady = false;     // entrance 300ms setelah mount
    let dockHidden = false;    // auto-hide saat scroll ↓
    let wantHide = false;      // intensi arah scroll (hysteresis 8px)
    let lastY = 0;
    let servicesOpen = false;  // M-NAV-02 sheet
    let sheetSeg = 'lain';     // 'lain' | 'paid' | 'tools'
    let path = '/';
    let keyboardOpen = false;
    let reduced = false;
    let inPricingFaq = false;
    let shortPage = false;

    const waBase = 'https://wa.me/62811919328';

    // Prefill kontekstual per halaman — angka fee HANYA yang terverifikasi di offer.json
    // (Meta 3,5jt · Google/TikTok/YouTube mulai 2,5jt). Sisanya tanpa angka (jangan karang).
    const WA_GENERAL = 'Halo Beriklan, saya ingin audit gratis untuk campaign iklan bisnis saya. Mohon info.';
    const WA_CTX = [
        ['/blog/', { label: 'Tanya via WA', svc: 'blog', price: '', msg: 'Halo Beriklan, saya mau bertanya soal artikel di blog Anda. Mohon info.' }],
        ['/order/', { label: 'Chat WA', svc: 'order', price: '', msg: 'Halo Beriklan, saya sedang mengisi form order. Mohon info.' }],
        ['/jasa-iklan-facebook/', { label: 'Chat WA', svc: 'jasa-iklan-facebook', price: '3.500.000', msg: 'Halo Beriklan, saya ingin audit gratis untuk Meta Ads (FB+IG) (fee Rp 3.500.000/bln, di luar budget iklan). Mohon info.' }],
        ['/jasa-iklan-instagram/', { label: 'Chat WA', svc: 'jasa-iklan-instagram', price: '3.500.000', msg: 'Halo Beriklan, saya ingin audit gratis untuk Meta Ads (FB+IG) (fee Rp 3.500.000/bln, di luar budget iklan). Mohon info.' }],
        ['/jasa-iklan-google/', { label: 'Chat WA', svc: 'jasa-iklan-google', price: '2.500.000', msg: 'Halo Beriklan, saya ingin audit gratis untuk Google Ads (fee mulai Rp 2.500.000/bln, di luar budget iklan). Mohon info.' }],
        ['/jasa-iklan-tiktok/', { label: 'Chat WA', svc: 'jasa-iklan-tiktok', price: '2.500.000', msg: 'Halo Beriklan, saya ingin audit gratis untuk TikTok Ads (fee mulai Rp 2.500.000/bln, di luar budget iklan). Mohon info.' }],
        ['/jasa-iklan-youtube/', { label: 'Chat WA', svc: 'jasa-iklan-youtube', price: '2.500.000', msg: 'Halo Beriklan, saya ingin audit gratis untuk YouTube Ads (fee mulai Rp 2.500.000/bln, di luar budget iklan). Mohon info.' }],
        ['/jasa-digital-marketing/', { label: 'Chat WA', svc: 'jasa-digital-marketing', price: '', msg: 'Halo Beriklan, saya ingin audit gratis untuk digital marketing multi-channel (fee sesuai scope, di luar budget iklan). Mohon info.' }],
        ['/jasa-kelola-instagram/', { label: 'Chat WA', svc: 'jasa-kelola-instagram', price: '', msg: 'Halo Beriklan, saya tertarik dengan Jasa Kelola Instagram. Mohon info fee dan cara mulai.' }],
        ['/jasa-kelola-tiktok/', { label: 'Chat WA', svc: 'jasa-kelola-tiktok', price: '', msg: 'Halo Beriklan, saya tertarik dengan Jasa Kelola TikTok. Mohon info fee dan cara mulai.' }],
        ['/jasa-buzzer-live/', { label: 'Chat WA', svc: 'jasa-buzzer-live', price: '25000-175000', msg: 'Halo Beriklan, saya tertarik dengan Buzzer Live 25rb – 175rb per sesi. Mohon info ketersediaan talent.' }],
        ['/jasa-pembuatan-website/', { label: 'Chat WA', svc: 'jasa-pembuatan-website', price: '', msg: 'Halo Beriklan, saya tertarik dengan Jasa Pembuatan Website. Mohon info.' }],
        ['/jasa-pembuatan-landing-page/', { label: 'Chat WA', svc: 'jasa-pembuatan-landing-page', price: '', msg: 'Halo Beriklan, saya tertarik dengan Jasa Pembuatan Landing Page. Mohon info.' }],
        ['/jasa-seo/', { label: 'Chat WA', svc: 'jasa-seo', price: '2.500.000', msg: 'Halo Beriklan, saya tertarik dengan SEO Retainer Rp 2.500.000/bulan. Mohon info cara mulai.' }],
        ['/kontak/', { label: 'Chat WA', svc: 'kontak', price: '', msg: WA_GENERAL }],
    ];
    let waLabel = 'Chat WA';
    let waMsg = WA_GENERAL;
    let svcSlug = '';
    let svcPrice = '';

    function resolveCtx(p) {
        // override ala socio FloatingTabDock: <body data-dock-cta="Label|href">
        try {
            const ov = document.body.dataset.dockCta;
            if (ov && ov.indexOf('|') > -1) {
                const parts = ov.split('|');
                waLabel = (parts[0] || 'Chat WA').trim() || 'Chat WA';
                return { href: parts[1].trim(), svc: '', price: '' };
            }
        } catch (e) { /* abaikan */ }
        let best = null;
        for (const [prefix, ctx] of WA_CTX) {
            if (p === prefix || p.indexOf(prefix) === 0) {
                if (!best || prefix.length > best[0].length) best = [prefix, ctx];
            }
        }
        const ctx = best ? best[1] : { label: 'Chat WA', svc: '', price: '', msg: WA_GENERAL };
        waLabel = ctx.label;
        waMsg = ctx.msg;
        svcSlug = ctx.svc;
        svcPrice = ctx.price;
        return null;
    }
    let waOverrideHref = '';

    // Isi sheet M-NAV-02 — SEMUA URL terverifikasi ada di src/pages/*.astro
    const SHEET_LINKS = {
        paid: [
            ['Meta Ads (FB+IG)', '/jasa-iklan-facebook/'],
            ['Instagram Ads', '/jasa-iklan-instagram/'],
            ['Google Ads', '/jasa-iklan-google/'],
            ['TikTok Ads', '/jasa-iklan-tiktok/'],
            ['YouTube Ads', '/jasa-iklan-youtube/'],
            ['Digital Marketing', '/jasa-digital-marketing/'],
        ],
        lain: [
            ['Kelola Instagram', '/jasa-kelola-instagram/'],
            ['Kelola TikTok', '/jasa-kelola-tiktok/'],
            ['Buzzer Live', '/jasa-buzzer-live/'],
            ['Pembuatan Website', '/jasa-pembuatan-website/'],
            ['Landing Page', '/jasa-pembuatan-landing-page/'],
            ['SEO', '/jasa-seo/'],
            ['Kontak', '/kontak/'],
            ['Order', '/order/'],
        ],
        tools: [
            ['Kalkulator Budget', '/kalkulator-budget-iklan/'],
            ['Kalkulator ROAS', '/kalkulator-roas/'],
            ['Kalkulator ROI', '/kalkulator-roi/'],
            ['Audit Campaign', '/#audit'],
            ['Order', '/order/'],
        ],
    };
    const SEG_LABEL = { lain: 'Layanan lain', paid: 'Paid Ads', tools: 'Tools' };

    const phoneLink = "tel:+62811919328";
    const mailLink = "mailto:info@beriklan.co.id?subject=Konsultasi%20Iklan";

    function evalDock() {
        if (!isMobile) { dockHidden = false; return; }
        const y = window.scrollY || 0;
        const doc = document.documentElement;
        const max = Math.max(1, doc.scrollHeight - window.innerHeight);
        shortPage = max < window.innerHeight * 0.6;
        const prog = y / max;
        // Terkunci tampil: halaman pendek · progress >60% · di #pricing/#faq · paling atas.
        // (perbaikan P0-3 atas pola auto-hide socio)
        const locked = shortPage || prog > 0.6 || inPricingFaq || y <= 4;
        dockHidden = (wantHide && !locked) || keyboardOpen;
    }

    onMount(() => {
        try {
            reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch (e) { /* abaikan */ }

        const checkMobile = () => {
            const next = window.innerWidth < 768;
            if (next !== isMobile) {
                isMobile = next;
                if (!next && servicesOpen) closeServices();
                evalDock();
            }
        };
        checkMobile();

        try {
            path = window.location.pathname || '/';
            const ov = resolveCtx(path);
            if (ov) waOverrideHref = ov.href;
            // Default segmen sheet: Paid Ads bila sedang di halaman jasa iklan
            if (path.indexOf('/jasa-iklan-') === 0) sheetSeg = 'paid';
        } catch (e) { /* abaikan */ }

        // Entrance dock 300ms setelah load (bukan nunggu scroll)
        const ready = setTimeout(() => { dockReady = true; }, 300);

        const handleScroll = () => {
            if (rafId) return;
            rafId = requestAnimationFrame(() => {
                const y = window.scrollY || 0;
                // Desktop legacy: panel muncul setelah scroll 500
                const next = y > 500;
                if (next !== visible) visible = next;
                // Dock: intensi arah + hysteresis 8px
                if (isMobile) {
                    const dy = y - lastY;
                    if (Math.abs(dy) > 8) {
                        wantHide = dy > 0 && y > 4;
                        lastY = y;
                    }
                    evalDock();
                }
                rafId = null;
            });
        };
        window.addEventListener('scroll', handleScroll, { passive: true });
        window.addEventListener('resize', checkMobile, { passive: true });

        // Kunci tampil saat #pricing / #faq terlihat
        let io = null;
        try {
            const secs = [document.getElementById('pricing'), document.getElementById('faq')].filter(Boolean);
            if (secs.length && 'IntersectionObserver' in window) {
                io = new IntersectionObserver((entries) => {
                    inPricingFaq = entries.some((e) => e.isIntersecting);
                    evalDock();
                }, { threshold: 0 });
                secs.forEach((s) => io.observe(s));
            }
        } catch (e) { /* abaikan */ }

        // Keyboard terbuka → dock turun (supaya input tak tertutup)
        const onFocusIn = (e) => {
            if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
                keyboardOpen = true;
                evalDock();
            }
        };
        const onFocusOut = () => {
            setTimeout(() => { keyboardOpen = false; evalDock(); }, 150);
        };
        const onKey = (e) => {
            if (e.key === 'Escape' && servicesOpen) closeServices();
        };
        document.addEventListener('focusin', onFocusIn);
        document.addEventListener('focusout', onFocusOut);
        document.addEventListener('keydown', onKey);

        handleScroll();
        return () => {
            clearTimeout(ready);
            window.removeEventListener('scroll', handleScroll);
            window.removeEventListener('resize', checkMobile);
            document.removeEventListener('focusin', onFocusIn);
            document.removeEventListener('focusout', onFocusOut);
            document.removeEventListener('keydown', onKey);
            if (io) io.disconnect();
            if (rafId) cancelAnimationFrame(rafId);
            if (servicesOpen && typeof document !== 'undefined') document.body.style.overflow = '';
        };
    });

    function buzz(ms) {
        // Haptic ringan — gated reduced-motion (pola socio haptic.ts)
        try {
            if (navigator.vibrate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                navigator.vibrate(ms || 10);
            }
        } catch (e) { /* abaikan */ }
    }

    function closePanel() {
        panelOpen = false;
        unread = false;
    }

    function reopenPanel() {
        buzz(10);
        panelOpen = true;
        unread = false;
    }

    function setServicesOpen(open) {
        servicesOpen = open;
        if (typeof document !== 'undefined') {
            document.body.style.overflow = open ? 'hidden' : '';
        }
    }

    function toggleServices() {
        buzz(10);
        setServicesOpen(!servicesOpen);
    }

    function closeServices() {
        setServicesOpen(false);
    }
</script>

{#if visible && !isMobile}
    <div class="fixed z-50 hidden md:flex flex-col items-end gap-3 pointer-events-none" style="bottom: max(1rem, env(safe-area-inset-bottom)); right: max(1rem, env(safe-area-inset-right));">
        <!-- Desktop: panel toggleable via X in header & FAB mini launcher (TIDAK BERUBAH — D14 mobile only) -->
        {#if panelOpen}
            <div class="pointer-events-auto sticky-panel bg-white rounded-2xl shadow-2xl border border-gray-100 w-[280px] overflow-hidden">
                <div class="relative bg-gradient-to-br from-ink via-primary-2 to-ink px-4 py-4 text-white">
                    <div class="absolute inset-0 pointer-events-none" style="background: radial-gradient(circle at 80% 20%, rgba(245,158,11,0.25) 0%, transparent 50%);"></div>
                    <button
                        type="button"
                        on:click={closePanel}
                        aria-label="Sembunyikan panel"
                        class="absolute top-2.5 right-2.5 z-10 w-9 h-9 rounded-full bg-white/15 hover:bg-white/30 active:bg-white/40 flex items-center justify-center transition"
                    >
                        <X class="w-4 h-4" strokeWidth="2.5" />
                    </button>
                    <div class="relative flex items-center gap-2.5">
                        <div class="relative">
                            <div class="w-10 h-10 rounded-full bg-gradient-to-br from-accent to-orange-500 flex items-center justify-center shadow-lg">
                                <svg class="w-5 h-5 text-ink" fill="currentColor" viewBox="0 0 24 24"><path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448L.057 24z"/></svg>
                            </div>
                            <span class="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-green-500 rounded-full border-2 border-ink live-dot"></span>
                        </div>
                        <div class="min-w-0">
                            <p class="font-display font-bold text-sm leading-tight">Konsultan Beriklan</p>
                            <p class="text-[10px] text-white/70 mt-0.5">Respon 1 jam · jam kerja</p>
                        </div>
                    </div>
                </div>
                <div class="p-2.5 space-y-1.5">
                    <a
                        href={"https://wa.me/62811919328?text=" + encodeURIComponent("Halo Beriklan, saya ingin mendiskusikan strategi campaign iklan untuk bisnis saya")}
                        target="_blank"
                        rel="noopener"
                        class="flex items-center gap-2.5 p-2.5 rounded-xl bg-ink text-white hover:bg-accent hover:text-ink transition-all group"
                    >
                        <div class="w-9 h-9 rounded-lg bg-white/10 group-hover:bg-ink/10 flex items-center justify-center shrink-0">
                            <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448L.057 24z"/></svg>
                        </div>
                        <div class="flex-1 min-w-0 text-left">
                            <p class="font-bold text-sm leading-tight">Chat WhatsApp</p>
                            <p class="text-[10px] opacity-70 leading-tight">Konsultasi</p>
                        </div>
                        <ArrowRight class="w-3.5 h-3.5 opacity-70 group-hover:translate-x-0.5 transition" />
                    </a>
                    <a
                        href={phoneLink}
                        class="flex items-center gap-2.5 p-2.5 rounded-xl hover:bg-soft transition-all"
                    >
                        <div class="w-9 h-9 rounded-lg bg-soft flex items-center justify-center shrink-0">
                            <Phone class="w-4 h-4 text-ink" />
                        </div>
                        <div class="flex-1 min-w-0 text-left">
                            <p class="font-bold text-[13px] text-ink leading-tight">+62 81.1919.328</p>
                            <p class="text-[10px] text-muted leading-tight">Telepon langsung</p>
                        </div>
                    </a>
                    <a
                        href={mailLink}
                        class="flex items-center gap-2.5 p-2.5 rounded-xl hover:bg-soft transition-all"
                    >
                        <div class="w-9 h-9 rounded-lg bg-soft flex items-center justify-center shrink-0">
                            <Mail class="w-4 h-4 text-ink" />
                        </div>
                        <div class="flex-1 min-w-0 text-left">
                            <p class="font-bold text-[13px] text-ink leading-tight">info@beriklan.co.id</p>
                            <p class="text-[10px] text-muted leading-tight">Email detail</p>
                        </div>
                    </a>
                </div>
            </div>
        {/if}

        <!-- Desktop mini launcher to re-open panel -->
        {#if !panelOpen}
            <button
                type="button"
                on:click={reopenPanel}
                class="pointer-events-auto relative w-12 h-12 rounded-full bg-gradient-to-br from-accent to-orange-500 text-ink shadow-xl flex items-center justify-center fab-btn group"
                aria-label="Buka panel kontak"
                aria-expanded={panelOpen}
            >
                <span class="relative w-5 h-5">
                    <MessageCircle class="w-full h-full group-hover:scale-110 transition-transform" fill="currentColor" />
                </span>
                {#if unread}
                    <span class="absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border-2 border-white shadow-md">1</span>
                {/if}
            </button>
        {/if}
    </div>
{/if}

{#if isMobile && dockReady}
    <!-- Premium mobile action dock: logo above is home; two clear actions below. -->
    <nav
        aria-label="Navigasi utama mobile"
        class="mobile-dock md:hidden"
        class:dock-hidden={dockHidden || servicesOpen}
        class:reduced={reduced}
        aria-hidden={dockHidden || servicesOpen ? 'true' : 'false'}
    >
        <button
            type="button"
            class="dock-services"
            aria-expanded={servicesOpen}
            aria-controls="mobile-services-sheet"
            aria-label="Buka daftar layanan"
            tabindex={dockHidden || servicesOpen ? -1 : undefined}
            on:click={toggleServices}
        >
            <span class="dock-service-icon" aria-hidden="true">
                <LayoutGrid class="dock-service-ic" strokeWidth="1.8" />
            </span>
            <span class="dock-service-copy">
                <span class="dock-service-title">Layanan</span>
                <span class="dock-service-sub">Semua solusi</span>
            </span>
        </button>
        <a
            href={waOverrideHref || (waBase + '?text=' + encodeURIComponent(waMsg))}
            target="_blank"
            rel="noopener"
            class="dock-cta"
            data-cta="dock-wa"
            data-cta-location="pill-dock"
            data-service={svcSlug}
            data-price={svcPrice}
            aria-label={waLabel + ' via WhatsApp'}
            tabindex={dockHidden || servicesOpen ? -1 : undefined}
            on:click={() => buzz(16)}
        >
            <span class="dock-cta-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="currentColor" focusable="false">
                    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884a9.825 9.825 0 016.988 2.898 9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
                </svg>
            </span>
            <span class="dock-cta-copy">
                <span class="dock-cta-title">Konsultasi</span>
                <span class="dock-cta-sub">via WhatsApp</span>
            </span>
            <ArrowRight class="dock-cta-arrow" strokeWidth="2.2" aria-hidden="true" />
        </a>
    </nav>

    <!-- M-NAV-02 · premium services bottom sheet (mobile only) -->
    {#if servicesOpen}
        <button
            type="button"
            class="fixed inset-0 z-[69] bg-[#050914]/70 backdrop-blur-md md:hidden"
            aria-label="Tutup menu layanan"
            on:click={closeServices}
        ></button>
        <div
            id="mobile-services-sheet"
            class="services-sheet md:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Daftar layanan Beriklan"
        >
            <div class="sheet-grabber" aria-hidden="true"></div>
            <div class="sheet-head">
                <div>
                    <p class="sheet-title">Pilih layanan</p>
                    <p class="sheet-subtitle">Solusi terukur untuk tujuan bisnis Anda.</p>
                </div>
                <button type="button" class="sheet-close" aria-label="Tutup" on:click={closeServices}>
                    <X class="w-5 h-5" strokeWidth="2.2" />
                </button>
            </div>
            <div class="sheet-seg" role="group" aria-label="Kelompok layanan">
                {#each ['lain', 'paid', 'tools'] as seg}
                    <button
                        type="button"
                        aria-pressed={sheetSeg === seg}
                        class="seg-btn"
                        class:seg-active={sheetSeg === seg}
                        on:click={() => { buzz(10); sheetSeg = seg; }}
                    >{SEG_LABEL[seg]}</button>
                {/each}
            </div>
            <div class="sheet-list">
                {#each SHEET_LINKS[sheetSeg] as [label, href]}
                    <a href={href} class="sheet-link" on:click={() => buzz(10)}>
                        <span class="sheet-dot" aria-hidden="true"></span>
                        <span class="sheet-link-label">{label}</span>
                        <ArrowRight class="w-4 h-4 sheet-arrow" aria-hidden="true" />
                    </a>
                {/each}
            </div>
            <a href={phoneLink} class="sheet-call">
                <Phone class="w-4 h-4" aria-hidden="true" />
                <span>Butuh cepat? <strong>Telepon +62 81.1919.328</strong></span>
            </a>
        </div>
    {/if}
{/if}

<style>
    /* Token lokal untuk action dock dan services sheet. Nilai mengikuti Midnight Studio
       supaya overlay mobile terasa sebagai satu sistem dengan hero, bukan aplikasi terpisah. */
    .mobile-dock,
    .services-sheet {
        --dock-ink: #f4f6fb;
        --dock-muted: #aab5c7;
        --dock-accent: #f7b23b;
        --dock-bg: #0b1426;
        --dock-line: rgba(255, 255, 255, 0.12);
        --dock-ease: cubic-bezier(0.16, 1, 0.3, 1);
    }

    /* Ruang bawah khusus mobile agar konten terakhir tidak tertutup dock. */
    @media (max-width: 767px) {
        :global(body) {
            padding-bottom: calc(92px + env(safe-area-inset-bottom));
        }
    }

    /* ========== Mobile action dock — Midnight glass + amber conversion CTA ========== */
    .mobile-dock {
        position: fixed;
        left: 14px;
        right: 14px;
        bottom: 12px;
        z-index: 50;
        display: grid;
        grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.5fr);
        gap: 8px;
        padding: 7px;
        padding-bottom: calc(7px + env(safe-area-inset-bottom));
        border-radius: 24px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: linear-gradient(145deg, rgba(20, 31, 54, 0.97), rgba(8, 14, 27, 0.98));
        -webkit-backdrop-filter: blur(24px) saturate(150%);
        backdrop-filter: blur(24px) saturate(150%);
        box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.12),
            0 18px 48px -12px rgba(0, 0, 0, 0.72),
            0 0 0 1px rgba(0, 0, 0, 0.22),
            0 0 36px -20px rgba(247, 178, 59, 0.55);
        transition: transform 420ms var(--dock-ease), opacity 260ms ease;
        /* backwards, bukan both: setelah entrance selesai, .dock-hidden harus bisa
           mengalahkan opacity/transform (regresi scroll-hide yang sudah diperbaiki). */
        animation: dock-in 520ms var(--dock-ease) backwards;
        isolation: isolate;
    }
    .mobile-dock::before {
        content: '';
        position: absolute;
        top: 0;
        left: 18%;
        right: 18%;
        height: 1px;
        background: linear-gradient(90deg, transparent, rgba(247, 178, 59, 0.75), transparent);
        pointer-events: none;
    }
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
        .mobile-dock { background: #0b1426; }
    }
    @keyframes dock-in {
        from { opacity: 0; transform: translateY(18px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .mobile-dock.dock-hidden {
        transform: translateY(120%);
        opacity: 0;
        pointer-events: none;
    }
    .mobile-dock.reduced {
        transition: opacity 200ms ease;
        animation-duration: 200ms;
    }
    .mobile-dock.reduced.dock-hidden { transform: none; }
    .mobile-dock :is(a, button):focus-visible {
        outline: 2px solid var(--dock-accent);
        outline-offset: 3px;
    }

    .dock-services {
        min-width: 0;
        min-height: 56px;
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 18px;
        border: 1px solid rgba(255, 255, 255, 0.07);
        background: rgba(255, 255, 255, 0.035);
        color: var(--dock-ink);
        transition: transform 160ms var(--dock-ease), background-color 180ms ease, border-color 180ms ease;
        -webkit-tap-highlight-color: transparent;
    }
    .dock-services:hover,
    .dock-services:active {
        background: rgba(255, 255, 255, 0.075);
        border-color: rgba(247, 178, 59, 0.28);
    }
    .dock-services:active { transform: scale(0.97); }
    .dock-service-icon {
        width: 30px;
        height: 30px;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 10px;
        background: rgba(247, 178, 59, 0.12);
        border: 1px solid rgba(247, 178, 59, 0.2);
        color: var(--dock-accent);
    }
    .dock-service-ic { width: 17px; height: 17px; }
    .dock-service-copy {
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
        text-align: left;
    }
    .dock-service-title {
        font-size: 12.5px;
        font-weight: 750;
        line-height: 1.05;
        white-space: nowrap;
    }
    .dock-service-sub {
        font-size: 9.5px;
        font-weight: 550;
        line-height: 1.1;
        color: var(--dock-muted);
        white-space: nowrap;
    }

    .dock-cta {
        position: relative;
        overflow: hidden;
        min-width: 0;
        min-height: 56px;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 11px 7px 8px;
        border-radius: 18px;
        background: linear-gradient(135deg, #f7b23b 0%, #f59e0b 100%);
        color: #14100a;
        box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.42),
            0 10px 24px -12px rgba(247, 178, 59, 0.8);
        transition: transform 160ms var(--dock-ease), box-shadow 180ms ease;
        -webkit-tap-highlight-color: transparent;
    }
    .dock-cta:hover {
        box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.5),
            0 14px 28px -12px rgba(247, 178, 59, 0.9);
    }
    .dock-cta:active { transform: scale(0.975); }
    .dock-cta-icon {
        width: 32px;
        height: 32px;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 9999px;
        background: #0a1122;
        color: var(--dock-accent);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
    }
    .dock-cta-icon svg { width: 17px; height: 17px; }
    .dock-cta-copy {
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
        text-align: left;
    }
    .dock-cta-title {
        font-size: 13.5px;
        font-weight: 850;
        line-height: 1.05;
        white-space: nowrap;
    }
    .dock-cta-sub {
        font-size: 9.5px;
        font-weight: 650;
        line-height: 1.1;
        opacity: 0.76;
        white-space: nowrap;
    }
    .dock-cta-arrow {
        width: 14px;
        height: 14px;
        margin-left: auto;
        flex-shrink: 0;
        transition: transform 180ms var(--dock-ease);
    }
    .dock-cta:hover .dock-cta-arrow { transform: translateX(2px); }
    .dock-cta::after {
        content: '';
        position: absolute;
        top: 0;
        left: -80%;
        width: 55%;
        height: 100%;
        background: linear-gradient(110deg, transparent 20%, rgba(255, 255, 255, 0.42) 50%, transparent 80%);
        animation: dock-sheen 5.5s ease-in-out infinite;
        pointer-events: none;
    }
    @keyframes dock-sheen {
        0%, 62% { left: -80%; }
        82%, 100% { left: 150%; }
    }
    .mobile-dock.reduced .dock-cta::after { display: none; }

    @media (max-width: 360px) {
        .mobile-dock { grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.35fr); }
        .dock-service-sub,
        .dock-cta-arrow { display: none; }
        .dock-services,
        .dock-cta { padding-left: 7px; padding-right: 7px; }
    }

    /* ========== M-NAV-02 · premium services sheet ========== */
    .services-sheet {
        position: fixed;
        left: 12px;
        right: 12px;
        bottom: calc(12px + env(safe-area-inset-bottom));
        z-index: 70;
        background: linear-gradient(160deg, rgba(18, 28, 50, 0.98), rgba(8, 14, 27, 0.99));
        -webkit-backdrop-filter: blur(24px) saturate(150%);
        backdrop-filter: blur(24px) saturate(150%);
        border-radius: 28px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.12),
            0 -18px 60px -20px rgba(0, 0, 0, 0.85),
            0 0 44px -24px rgba(247, 178, 59, 0.4);
        padding: 10px 12px 12px;
        max-height: 68dvh;
        display: flex;
        flex-direction: column;
        animation: sheet-in 360ms var(--dock-ease) both;
    }
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
        .services-sheet { background: #0b1426; }
    }
    @keyframes sheet-in {
        from { opacity: 0; transform: translateY(28px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .sheet-grabber {
        width: 38px;
        height: 4px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.26);
        margin: 2px auto 10px;
    }
    .sheet-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 0 4px 12px;
    }
    .sheet-title {
        font-size: 20px;
        font-weight: 800;
        letter-spacing: -0.02em;
        color: var(--dock-ink);
    }
    .sheet-subtitle {
        margin-top: 3px;
        font-size: 11px;
        line-height: 1.35;
        color: var(--dock-muted);
    }
    .sheet-close {
        width: 44px;
        height: 44px;
        flex-shrink: 0;
        border-radius: 9999px;
        border: 1px solid rgba(255, 255, 255, 0.09);
        background: rgba(255, 255, 255, 0.06);
        color: var(--dock-ink);
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 160ms var(--dock-ease), background-color 160ms ease;
    }
    .sheet-close:active { transform: scale(0.9); background: rgba(255, 255, 255, 0.12); }
    .sheet-seg {
        display: flex;
        gap: 4px;
        background: rgba(0, 0, 0, 0.24);
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 9999px;
        padding: 4px;
        margin-bottom: 10px;
    }
    .seg-btn {
        flex: 1;
        min-width: 0;
        min-height: 40px;
        border-radius: 9999px;
        font-size: 11.5px;
        font-weight: 700;
        color: var(--dock-muted);
        transition: background-color 180ms ease, color 180ms ease, box-shadow 180ms ease;
    }
    .seg-btn.seg-active {
        background: var(--dock-accent);
        color: #14100a;
        box-shadow: 0 6px 16px -8px rgba(247, 178, 59, 0.8), inset 0 1px 0 rgba(255, 255, 255, 0.35);
    }
    .sheet-list {
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 2px;
        -webkit-overflow-scrolling: touch;
    }
    .sheet-link {
        display: flex;
        align-items: center;
        gap: 11px;
        min-height: 50px;
        padding: 10px 12px;
        border-radius: 14px;
        border: 1px solid transparent;
        background: rgba(255, 255, 255, 0.035);
        color: var(--dock-ink);
        font-size: 13.5px;
        font-weight: 650;
        transition: background-color 160ms ease, border-color 160ms ease, transform 160ms var(--dock-ease);
    }
    .sheet-link:hover,
    .sheet-link:active {
        background: rgba(247, 178, 59, 0.1);
        border-color: rgba(247, 178, 59, 0.24);
        transform: translateX(2px);
    }
    .sheet-dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background: var(--dock-accent);
        box-shadow: 0 0 12px rgba(247, 178, 59, 0.55);
        flex-shrink: 0;
    }
    .sheet-link-label { flex: 1; text-align: left; }
    .sheet-arrow { color: var(--dock-muted); flex-shrink: 0; }
    .sheet-call {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 10px;
        min-height: 50px;
        padding: 10px 14px;
        border-radius: 16px;
        border: 1px solid rgba(247, 178, 59, 0.3);
        background: rgba(247, 178, 59, 0.1);
        color: var(--dock-ink);
        font-size: 12.5px;
    }
    .sheet-call svg { color: var(--dock-accent); flex-shrink: 0; }
    .sheet-call strong { font-weight: 800; color: var(--dock-accent); }

    @media (max-width: 360px) {
        .sheet-title { font-size: 18px; }
        .seg-btn { font-size: 10.5px; }
    }
    @media (prefers-reduced-transparency: reduce) {
        .services-sheet { background: #0b1426; -webkit-backdrop-filter: none; backdrop-filter: none; }
    }

    /* ========== Desktop (TIDAK BERUBAH) ========== */
    .fab-btn {
        transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.25s ease;
    }
    .fab-btn:hover {
        transform: scale(1.08);
        box-shadow: 0 20px 40px -8px rgba(245, 158, 11, 0.5);
    }
    .fab-btn:active {
        transform: scale(0.96);
    }

    .live-dot {
        animation: live-pulse 1.8s ease-in-out infinite;
    }
    @keyframes live-pulse {
        0%, 100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.7); }
        50% { box-shadow: 0 0 0 6px rgba(34, 197, 94, 0); }
    }

    .sticky-panel {
        animation: panel-in 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
        transform-origin: bottom right;
    }
    @keyframes panel-in {
        from { opacity: 0; transform: translateY(16px) scale(0.95); }
        to { opacity: 1; transform: translateY(0) scale(1); }
    }

    @media (prefers-reduced-motion: reduce) {
        .mobile-dock,
        .services-sheet {
            animation-duration: 200ms;
        }
    }
</style>
