<script>
    import { onMount } from 'svelte';
    import { MessageCircle, X, Phone, Mail, ArrowRight, Home, LayoutGrid } from 'lucide-svelte';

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
            if (next !== isMobile) { isMobile = next; evalDock(); }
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
            if (e.key === 'Escape' && servicesOpen) servicesOpen = false;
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

    function goHome(e) {
        buzz(10);
        if (path === '/') {
            // Tap tab aktif = scroll ke atas (pola iOS), bukan reload
            try { e.preventDefault(); } catch (err) { /* abaikan */ }
            try {
                window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
            } catch (err) { window.scrollTo(0, 0); }
        }
    }

    function toggleServices() {
        buzz(10);
        servicesOpen = !servicesOpen;
    }

    function closeServices() {
        servicesOpen = false;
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
    <!-- M-BAR-01 · bottom pill dock (mobile only, md:hidden) -->
    <nav
        aria-label="Navigasi utama mobile"
        class="mobile-dock md:hidden"
        class:dock-hidden={dockHidden || servicesOpen}
        class:reduced
        aria-hidden={dockHidden || servicesOpen ? 'true' : 'false'}
    >
        <a
            href="/"
            class="dock-tab"
            class:tab-active={path === '/'}
            aria-current={path === '/' ? 'page' : undefined}
            aria-label="Beranda"
            on:click={goHome}
        >
            <span class="dock-tab-inner">
                <Home class="dock-ic" strokeWidth={path === '/' ? 2.2 : 1.7} fill={path === '/' ? 'currentColor' : 'none'} />
                <span class="dock-label">Beranda</span>
                {#if path === '/'}
                    <span class="dock-indicator" aria-hidden="true"></span>
                {/if}
            </span>
        </a>
        <button
            type="button"
            class="dock-tab"
            class:tab-active={servicesOpen}
            aria-expanded={servicesOpen}
            aria-label="Daftar layanan"
            on:click={toggleServices}
        >
            <span class="dock-tab-inner">
                <LayoutGrid class="dock-ic" strokeWidth={servicesOpen ? 2.2 : 1.7} fill={servicesOpen ? 'currentColor' : 'none'} />
                <span class="dock-label">Layanan</span>
                {#if servicesOpen}
                    <span class="dock-indicator" aria-hidden="true"></span>
                {/if}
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
            on:click={() => buzz(16)}
        >
            <MessageCircle class="dock-cta-ic" strokeWidth="2.2" />
            <span class="dock-cta-label">{waLabel}</span>
        </a>
    </nav>

    <!-- M-NAV-02 · services bottom sheet (mobile only) -->
    {#if servicesOpen}
        <button
            type="button"
            class="fixed inset-0 z-[69] bg-ink/55 backdrop-blur-sm md:hidden"
            aria-label="Tutup menu layanan"
            on:click={closeServices}
        ></button>
        <div
            class="services-sheet md:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Daftar layanan Beriklan"
        >
            <div class="sheet-grabber" aria-hidden="true"></div>
            <div class="sheet-head">
                <p class="sheet-title">Layanan</p>
                <button type="button" class="sheet-close" aria-label="Tutup" on:click={closeServices}>
                    <X class="w-5 h-5" strokeWidth="2.5" />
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
    /* Token lokal (mirror DESIGN-TOKENS.md §9 + tokens.css):
       tokens.css global saat ini TIDAK ter-load di halaman mana pun
       (global.css tidak di-import siapa pun — temuan pra-eksis, di luar scope M2),
       jadi dock + sheet mendefinisikan ulang token yang dibutuhkannya di scope sendiri.
       Nilai = ekuivalen hex dari token OKLCH (ink #0f1e3d, accent #f59e0b). */
    .mobile-dock,
    .services-sheet {
        --ink: #0f1e3d;
        --ink-2: #4b5872;
        --accent: #f59e0b;
        --accent-ink: #b45309;
        --accent-hover: #92400e;
        --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
    }

    /* body padding supaya konten tidak tertutup dock (ganti pb-24 di Layout, khusus mobile) */
    @media (max-width: 767px) {
        :global(body) {
            padding-bottom: calc(88px + env(safe-area-inset-bottom));
        }
    }

    /* ========== M-BAR-01 · pill dock — gaya iOS dock: frosted glass, tanpa border tebal ==========
       Tema Beriklan Bold Ledger: ink #0f1e3d, amber #f59e0b, WA green. Hard-shadow sticker DIHINDARI. */
    .mobile-dock {
        position: fixed;
        left: 12px;
        right: 12px;
        bottom: 12px;
        z-index: 50;
        display: grid;
        grid-template-columns: 1fr 1fr 1.4fr;
        gap: 4px;
        padding: 8px;
        padding-bottom: calc(8px + env(safe-area-inset-bottom));
        border-radius: 26px;
        border: 1px solid rgba(15, 30, 61, 0.06);
        background: rgba(255, 255, 255, 0.78);
        -webkit-backdrop-filter: blur(28px) saturate(180%);
        backdrop-filter: blur(28px) saturate(180%);
        box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.7),
            0 12px 32px -10px rgba(15, 30, 61, 0.28),
            0 2px 10px -2px rgba(15, 30, 61, 0.12);
        transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease;
        /* fill backwards (bukan both): animasi selesai TIDAK boleh keep frame
           opacity/transform — kalau both, ia outrank .dock-hidden (Bug #1 review). */
        animation: dock-in 450ms cubic-bezier(0.34, 1.56, 0.64, 1) backwards;
    }
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
        .mobile-dock { background: rgba(255, 255, 255, 0.96); }
    }
    @keyframes dock-in {
        from { opacity: 0; transform: translateY(16px); }
        to { opacity: 1; transform: translateY(0); }
    }
    .mobile-dock.dock-hidden,
    .mobile-dock.dock-behind {
        transform: translateY(120%);
        opacity: 0;
        pointer-events: none;
    }
    .mobile-dock.reduced {
        transition: opacity 200ms ease;
        animation-duration: 200ms;
    }
    .mobile-dock.reduced.dock-hidden,
    .mobile-dock.reduced.dock-behind {
        transform: none;
    }
    .mobile-dock :is(a, button):focus-visible {
        outline: 2px solid var(--accent-ink);
        outline-offset: 2px;
    }

    .dock-tab {
        min-height: 52px;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 9999px;
        padding: 8px 4px;
        color: var(--ink-2);
        transition: transform 150ms var(--ease-spring), color 150ms ease, background-color 150ms ease;
        -webkit-tap-highlight-color: transparent;
    }
    .dock-tab:active { transform: translateY(-3px) scale(0.96); }
    .dock-tab-inner {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 6px 14px 8px;
        border-radius: 16px;
        transition: background-color 200ms ease;
    }
    .dock-ic { width: 20px; height: 20px; transition: transform 220ms var(--ease-spring); }
    .dock-label {
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.02em;
        line-height: 1;
    }
    .dock-tab.tab-active { color: var(--ink); }
    .dock-tab.tab-active .dock-tab-inner { background: rgba(245, 158, 11, 0.13); }
    .dock-tab.tab-active .dock-ic { color: var(--accent-ink); transform: translateY(-1px) scale(1.06); }
    .dock-indicator {
        position: absolute;
        bottom: 1px;
        left: 50%;
        margin-left: -7px;
        height: 4px;
        width: 14px;
        border-radius: 9999px;
        background: var(--accent);
        animation: dock-pop 400ms var(--ease-spring) both;
    }
    @keyframes dock-pop {
        from { transform: scaleX(0); }
        to { transform: scaleX(1); }
    }

    .dock-cta {
        position: relative;
        overflow: hidden;
        min-height: 52px;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        border-radius: 9999px;
        border: none;
        background: linear-gradient(180deg, #2fd873, #20c45c);
        color: var(--ink);
        box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.4),
            0 6px 18px -6px rgba(37, 211, 102, 0.55);
        padding: 8px 12px;
        transition: transform 150ms var(--ease-spring), filter 150ms ease;
        -webkit-tap-highlight-color: transparent;
    }
    .dock-cta:hover { filter: brightness(1.05); }
    .dock-cta:active { transform: translateY(-2px) scale(0.96); }
    .dock-cta-ic { width: 20px; height: 20px; flex-shrink: 0; }
    .dock-cta-label {
        font-size: 14px;
        font-weight: 800;
        line-height: 1;
        white-space: nowrap;
    }
    .dock-cta::after {
        content: '';
        position: absolute;
        top: 0;
        left: -100%;
        width: 60%;
        height: 100%;
        background: linear-gradient(110deg, transparent 20%, rgba(255, 255, 255, 0.55) 50%, transparent 80%);
        transition: left 700ms ease;
        pointer-events: none;
    }
    .dock-cta:hover::after,
    .dock-cta:focus-visible::after {
        left: 130%;
    }
    .mobile-dock.reduced .dock-cta::after,
    .mobile-dock.reduced .dock-indicator {
        animation: none;
    }
    .mobile-dock.reduced .dock-cta::after { display: none; }

    /* ========== M-NAV-02 · services sheet ========== */
    .services-sheet {
        position: fixed;
        left: 12px;
        right: 12px;
        bottom: calc(88px + env(safe-area-inset-bottom));
        z-index: 70;
        background: rgba(255, 255, 255, 0.96);
        -webkit-backdrop-filter: blur(20px) saturate(160%);
        backdrop-filter: blur(20px) saturate(160%);
        border-radius: 24px;
        border: 1px solid rgba(15, 30, 61, 0.08);
        box-shadow: 0 16px 48px -12px rgba(15, 30, 61, 0.28), 0 2px 10px -2px rgba(15, 30, 61, 0.12);
        padding: 8px 12px 12px;
        max-height: 62dvh;
        display: flex;
        flex-direction: column;
        animation: sheet-in 320ms cubic-bezier(0.34, 1.56, 0.64, 1) both;
    }
    @keyframes sheet-in {
        from { opacity: 0; transform: translateY(24px); }
        to { opacity: 1; transform: translateY(0); }
    }
    .sheet-grabber {
        width: 36px;
        height: 4px;
        border-radius: 9999px;
        background: rgba(15, 30, 61, 0.22);
        margin: 4px auto 8px;
    }
    .sheet-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 4px 8px;
    }
    .sheet-title { font-size: 17px; font-weight: 800; color: var(--ink); }
    .sheet-close {
        width: 44px;
        height: 44px;
        border-radius: 9999px;
        background: rgba(15, 30, 61, 0.07);
        color: var(--ink);
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 150ms var(--ease-spring), background-color 150ms ease;
    }
    .sheet-close:active { transform: scale(0.9); background: rgba(15, 30, 61, 0.12); }
    .sheet-seg {
        display: flex;
        gap: 4px;
        background: rgba(15, 30, 61, 0.06);
        border-radius: 9999px;
        padding: 3px;
        margin-bottom: 8px;
    }
    .seg-btn {
        flex: 1;
        min-height: 40px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 700;
        color: var(--ink-2);
        transition: background-color 180ms ease, color 180ms ease;
    }
    .seg-btn.seg-active {
        background: var(--ink);
        color: #fff;
        box-shadow: 0 2px 8px -2px rgba(15, 30, 61, 0.35);
    }
    .sheet-list {
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 2px;
        -webkit-overflow-scrolling: touch;
    }
    .sheet-link {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 48px;
        padding: 8px 12px;
        border-radius: 14px;
        color: var(--ink);
        font-size: 14px;
        font-weight: 600;
    }
    .sheet-link:hover,
    .sheet-link:active { background: rgba(15, 30, 61, 0.05); }
    .sheet-dot {
        width: 8px;
        height: 8px;
        border-radius: 9999px;
        background: var(--accent);
        flex-shrink: 0;
    }
    .sheet-link-label { flex: 1; text-align: left; }
    .sheet-arrow { color: var(--ink-2); flex-shrink: 0; }
    .sheet-call {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 8px;
        min-height: 52px;
        padding: 10px 14px;
        border-radius: 16px;
        border: 2px solid var(--ink);
        background: #fff;
        color: var(--ink);
        font-size: 13px;
    }
    .sheet-call strong { font-weight: 800; }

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
        .services-sheet,
        .dock-indicator {
            animation-duration: 200ms;
        }
    }
</style>
