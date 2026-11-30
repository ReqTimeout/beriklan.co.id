<script>
    import { onMount } from 'svelte';
    import { Wallet, Target, TrendingUp, Zap, Check, MessageCircle } from 'lucide-svelte';

    /* =========================================================================
       HERO KIT · Midnight Studio
       - Counter jalan saat kartu TERLIHAT (bukan di onMount) — Fase 1.3
       - Semua motion hormati prefers-reduced-motion — Fase 1.3
       - Ticker order live diwujudkan (tickerItems dulu kode mati) — Fase 1.3
       - Tab channel + parallax pointer + tilt — Fase 1.4
       Angka di bawah = CONTOH VISUAL (mock), bukan klaim hasil klien.
       ========================================================================= */

    const CHANNELS = [
        { id: 'meta',   label: 'Meta Ads',   roas: 4.2,  prev: 3.1, spend: 12, conv: 387, revenue: 50.4, cpa: 31, bars: [40, 55, 48, 70, 65, 85, 95] },
        { id: 'google', label: 'Google Ads', roas: 5.6,  prev: 4.2, spend: 18, conv: 512, revenue: 101.2, cpa: 24, bars: [35, 42, 55, 58, 72, 80, 92] },
        { id: 'tiktok', label: 'TikTok Ads', roas: 3.4,  prev: 2.1, spend: 8,  conv: 264, revenue: 27.2, cpa: 38, bars: [28, 44, 39, 58, 66, 74, 88] },
    ];
    let active = 0;

    let mounted = false;
    let reduced = false;
    let inView = false;
    let card = null;
    let tiltX = 0;
    let tiltY = 0;

    // angka yang tampil (di-animasi dari 0 → target channel aktif)
    let roas = 0;
    let spend = 0;
    let conv = 0;
    let revenue = 0;
    let cpa = 0;

    let rafId = null;
    function animateTo(target) {
        if (rafId) cancelAnimationFrame(rafId);
        if (reduced) {
            roas = +target.roas.toFixed(1); spend = target.spend; conv = target.conv;
            revenue = target.revenue; cpa = target.cpa;
            return;
        }
        const duration = 1600;
        const start = performance.now();
        function tick(now) {
            const t = Math.min((now - start) / duration, 1);
            const ease = 1 - Math.pow(1 - t, 3);
            roas = +(target.roas * ease).toFixed(2);
            spend = Math.round(target.spend * ease);
            conv = Math.round(target.conv * ease);
            revenue = +(target.revenue * ease).toFixed(1);
            cpa = Math.round(target.cpa * ease);
            if (t < 1) rafId = requestAnimationFrame(tick);
        }
        rafId = requestAnimationFrame(tick);
    }

    function selectChannel(i) {
        if (i === active) return;
        active = i;
        if (inView) animateTo(CHANNELS[i]);
    }

    // Parallax pointer halus — hanya untuk pointer presisi (mouse), mati di sentuh
    function onMove(e) {
        if (reduced || !card) return;
        const r = card.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        tiltY = +(nx * 7).toFixed(2);
        tiltX = +(-ny * 5).toFixed(2);
    }
    function onLeave() { tiltX = 0; tiltY = 0; }

    const tickerItems = [
        { Icon: Check, tone: 'green', text: 'Order #387 • Rp 487.000', sub: 'dari Meta Ads' },
        { Icon: TrendingUp, tone: 'amber', text: 'ROAS naik ke 5.1x', sub: 'TikTok Ads' },
        { Icon: MessageCircle, tone: 'sky', text: 'Lead baru masuk', sub: 'Google Search Ads' },
        { Icon: Target, tone: 'green', text: 'CPA turun 23%', sub: 'IG Ads minggu ini' },
    ];

    onMount(() => {
        mounted = true;
        try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* abaikan */ }

        // Counter baru jalan saat kartu masuk viewport — hemat & benar arahnya
        if (typeof IntersectionObserver !== 'undefined' && card) {
            const io = new IntersectionObserver((entries) => {
                if (entries.some((en) => en.isIntersecting)) {
                    inView = true;
                    animateTo(CHANNELS[active]);
                    io.disconnect();
                }
            }, { threshold: 0.25 });
            io.observe(card);
            // Failsafe (pola bk-reveal-failsafe di Layout.astro): kalau observer
            // tidak pernah fires (tab tersembunyi, IO diblokir, dsb) angka tidak
            // boleh membeku di 0 — paksa jalan setelah 3 detik.
            setTimeout(() => {
                if (!inView) { inView = true; animateTo(CHANNELS[active]); }
                io.disconnect();
            }, 3000);
        } else {
            inView = true;
            animateTo(CHANNELS[active]);
        }

        return () => { if (rafId) cancelAnimationFrame(rafId); };
    });
</script>

<div
    class="hv-root relative w-full max-w-lg mx-auto"
    style="--tx:{tiltX}deg; --ty:{tiltY}deg"
    on:mouseleave={onLeave}
>
    <!-- Glow backdrop -->
    <div class="absolute -inset-10 pointer-events-none perf-gpu" aria-hidden="true">
        <div class="hv-aura"></div>
    </div>

    <!-- Main card: dashboard mockup -->
    <div
        class="hv-card relative rounded-2xl overflow-hidden"
        bind:this={card}
        on:mousemove={onMove}
    >
        <!-- Window chrome -->
        <div class="hv-chrome flex items-center gap-1.5 px-4 py-3">
            <span class="w-2.5 h-2.5 rounded-full bg-red-400/80"></span>
            <span class="w-2.5 h-2.5 rounded-full bg-yellow-400/80"></span>
            <span class="w-2.5 h-2.5 rounded-full bg-green-400/80"></span>
            <span class="ml-3 text-[10px] font-mono hv-chrome-url flex items-center gap-1.5">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 002 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
                ads.beriklan.co.id/dashboard
            </span>
            <span class="ml-auto flex items-center gap-1 text-[9px] hv-live font-bold">
                <span class="live-dot relative w-1.5 h-1.5 rounded-full"></span>
                LIVE
            </span>
        </div>

        <div class="p-5 md:p-6 space-y-4">
            <!-- Tab channel — INTERAKTIF -->
            <div class="hv-tabs" role="tablist" aria-label="Contoh performa per channel">
                {#each CHANNELS as c, i}
                    <button
                        type="button"
                        role="tab"
                        aria-selected={i === active}
                        class="hv-tab"
                        class:is-active={i === active}
                        on:click={() => selectChannel(i)}
                    >{c.label}</button>
                {/each}
            </div>

            <!-- Top: period + status -->
            <div class="flex items-center justify-between">
                <div>
                    <p class="text-[10px] uppercase tracking-wider hv-dim font-bold">Campaign Performance</p>
                    <p class="text-base font-bold hv-bright mt-0.5">{CHANNELS[active].label} · November 2026</p>
                </div>
                <div class="flex items-center gap-1 hv-badge text-[10px] font-bold px-2 py-1 rounded-full badge-pop">
                    <svg class="w-2.5 h-2.5" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M5.293 9.707a1 1 0 010-1.414l4-4a1 1 0 011.414 0l4 4a1 1 0 01-1.414 1.414L11 7.414V15a1 1 0 11-2 0V7.414L6.707 9.707a1 1 0 01-1.414 0z" clip-rule="evenodd"/></svg>
                    +24%
                </div>
            </div>

            <!-- ROAS highlight -->
            <div class="roas-block rounded-xl p-5 relative overflow-hidden">
                <div class="absolute -right-6 -top-6 w-28 h-28 rounded-full pointer-events-none hv-orb-1"></div>
                <div class="absolute -left-4 -bottom-4 w-20 h-20 rounded-full pointer-events-none hv-orb-2"></div>
                <div class="relative">
                    <p class="text-[10px] uppercase tracking-wider hv-dim font-bold">Return on Ad Spend</p>
                    <div class="flex items-baseline gap-2 mt-1">
                        <span class="roas-num text-6xl font-display font-extrabold tracking-tight">{roas}</span>
                        <span class="text-2xl font-display font-extrabold">x</span>
                    </div>

                    <!-- {#key} memicu ulang animasi bar & garis tiap ganti channel -->
                    {#key active}
                        <div class="mt-4 grid grid-cols-7 gap-1 h-12 items-end">
                            {#each CHANNELS[active].bars as h, i}
                                <div class="bar flex-1 rounded-sm bar-anim" style="height: {h}%; opacity: {0.45 + i * 0.075}; animation-delay: {i * 80}ms;"></div>
                            {/each}
                        </div>
                    {/key}

                    <p class="text-[10px] hv-dim mt-2">
                        Naik dari <span class="hv-accent font-bold">{CHANNELS[active].prev}x</span> bulan lalu
                    </p>
                </div>
            </div>

            <!-- 4 metric cards -->
            <div class="grid grid-cols-4 gap-2">
                <div class="metric-card rounded-lg p-2.5">
                    <div class="w-5 h-5 rounded flex items-center justify-center mb-1.5 hv-chip-blue"><Wallet size="12" strokeWidth="2.5" /></div>
                    <p class="text-[8px] uppercase font-bold leading-tight hv-dim">Spend</p>
                    <p class="text-sm font-extrabold hv-bright mt-0.5">Rp{spend}jt</p>
                </div>
                <div class="metric-card rounded-lg p-2.5">
                    <div class="w-5 h-5 rounded flex items-center justify-center mb-1.5 hv-chip-purple"><Target size="12" strokeWidth="2.5" /></div>
                    <p class="text-[8px] uppercase font-bold leading-tight hv-dim">Conv.</p>
                    <p class="text-sm font-extrabold hv-bright mt-0.5">{conv}</p>
                </div>
                <div class="metric-card rounded-lg p-2.5">
                    <div class="w-5 h-5 rounded flex items-center justify-center mb-1.5 hv-chip-green"><TrendingUp size="12" strokeWidth="2.5" /></div>
                    <p class="text-[8px] uppercase font-bold leading-tight hv-dim">Revenue</p>
                    <p class="text-sm font-extrabold hv-good mt-0.5">{revenue}jt</p>
                </div>
                <div class="metric-card rounded-lg p-2.5">
                    <div class="w-5 h-5 rounded flex items-center justify-center mb-1.5 hv-chip-amber"><Zap size="12" strokeWidth="2.5" /></div>
                    <p class="text-[8px] uppercase font-bold leading-tight hv-dim">CPA</p>
                    <p class="text-sm font-extrabold hv-bright mt-0.5">Rp{cpa}k</p>
                </div>
            </div>

            <!-- 7-day trend -->
            <div class="metric-panel rounded-lg p-4">
                <div class="flex items-center justify-between mb-3">
                    <p class="text-[10px] hv-dim font-bold uppercase">7-day trend</p>
                    <div class="flex items-center gap-3 text-[9px] hv-dim">
                        <span class="flex items-center gap-1"><span class="w-2 h-0.5 hv-bright inline-block"></span>Spend</span>
                        <span class="flex items-center gap-1"><span class="w-2 h-0.5 hv-accent inline-block"></span>ROAS</span>
                    </div>
                </div>
                {#key active}
                    <svg viewBox="0 0 200 50" class="w-full h-14" preserveAspectRatio="none" aria-hidden="true">
                        <line x1="0" y1="25" x2="200" y2="25" stroke="rgba(255,255,255,.12)" stroke-width="0.5" stroke-dasharray="2 3"/>
                        <defs>
                            <linearGradient id="roasGrad" x1="0" x2="0" y1="0" y2="1">
                                <stop offset="0%" stop-color="#f7b23b" stop-opacity="0.34"/>
                                <stop offset="100%" stop-color="#f7b23b" stop-opacity="0"/>
                            </linearGradient>
                        </defs>
                        <polygon points="0,38 28,35 56,30 84,28 112,22 140,18 168,14 200,8 200,50 0,50" fill="url(#roasGrad)"/>
                        <polyline points="0,30 28,28 56,32 84,26 112,29 140,22 168,24 200,18" fill="none" stroke="rgba(244,246,251,.55)" stroke-width="1.5" stroke-linecap="round" class="trend-line trend-spend"/>
                        <polyline points="0,38 28,35 56,30 84,28 112,22 140,18 168,14 200,8" fill="none" stroke="#f7b23b" stroke-width="2" stroke-linecap="round" class="trend-line"/>
                        <circle cx="200" cy="8" r="3" fill="#f7b23b" class="hv-pulse"/>
                        <circle cx="200" cy="8" r="6" fill="#f7b23b" opacity="0.3" class="hv-pulse-ring"/>
                    </svg>
                {/key}
            </div>
        </div>
    </div>

    <!-- Ticker order live — dulu tickerItems kode mati, kini dirender -->
    {#if mounted}
        <div class="hv-ticker absolute -left-3 md:-left-10 bottom-8 rounded-xl p-2.5 w-56 hidden sm:block overflow-hidden" aria-label="Contoh aktivitas konversi" role="log">
            <div class="hv-ticker-track">
                {#each [...tickerItems, ...tickerItems] as it}
                    <div class="hv-ticker-row flex items-center gap-2">
                        <div class="w-7 h-7 rounded-full flex items-center justify-center shrink-0 hv-t-{it.tone}">
                            <svelte:component this={it.Icon} size="13" strokeWidth="2.5" />
                        </div>
                        <div class="flex-1 min-w-0">
                            <p class="text-[10px] font-bold hv-bright truncate">{it.text}</p>
                            <p class="text-[9px] hv-dim truncate">{it.sub}</p>
                        </div>
                    </div>
                {/each}
            </div>
        </div>
    {/if}

    <!-- Floating notifications -->
    {#if mounted}
        <div class="hv-float hv-float-2 absolute -right-3 md:-right-12 top-12 rounded-xl p-3 w-52 hidden md:flex items-start gap-2" style="animation: floatNotif 6s ease-in-out infinite 2s;">
            <div class="w-8 h-8 rounded-full flex items-center justify-center shrink-0 hv-chip-amber">
                <TrendingUp size="16" strokeWidth="2.5" />
            </div>
            <div class="flex-1 min-w-0">
                <p class="text-[10px] font-bold hv-bright">ROAS update</p>
                <p class="text-[10px] hv-dim truncate">TikTok naik ke 5.1x</p>
                <p class="text-[9px] hv-accent font-bold mt-0.5">+18% minggu ini</p>
            </div>
        </div>
    {/if}

    {#if mounted}
        <div class="hv-float hv-float-3 absolute -right-2 md:-right-6 bottom-32 rounded-xl p-3 w-48 hidden lg:flex items-center gap-2" style="animation: floatNotif 7s ease-in-out infinite 3s;">
            <div class="w-7 h-7 rounded-full flex items-center justify-center shrink-0 hv-chip-purple">
                <Target size="14" strokeWidth="2.5" />
            </div>
            <div class="flex-1 min-w-0">
                <p class="text-[10px] font-bold hv-bright">CPA turun 23%</p>
                <p class="text-[9px] hv-dim">IG Ads optimization</p>
            </div>
        </div>
    {/if}

    <!-- Penanda jujur: ini mock, bukan klaim hasil klien -->
    <span class="hv-mock">contoh visual</span>
</div>

<style>
    /* Semua warna lewat token --bk-* (turun dari [data-theme="midnight"] di hero).
       Fallback gelap dipasang supaya kartu tetap benar kalau dipakai di luar tema. */
    .hv-root { perspective: 1200px; }

    .hv-aura {
        position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
        width: 500px; height: 500px; border-radius: 9999px;
        background: radial-gradient(circle, rgba(247,178,59,.20) 0%, rgba(56,189,248,.10) 45%, transparent 70%);
        filter: blur(56px);
        animation: hv-aura-breathe 8s ease-in-out infinite;
    }
    @keyframes hv-aura-breathe {
        0%, 100% { opacity: .7; transform: translate(-50%, -50%) scale(1); }
        50%      { opacity: 1;  transform: translate(-50%, -50%) scale(1.08); }
    }

    /* --- kartu kaca gelap + tilt pointer --- */
    .hv-card {
        background: linear-gradient(165deg, rgba(255,255,255,.075) 0%, rgba(255,255,255,.035) 100%);
        border: 1px solid var(--bk-line, rgba(255,255,255,.10));
        box-shadow: var(--bk-sh-2, inset 0 1px 0 rgba(255,255,255,.12), 0 30px 70px -30px rgba(0,0,0,.9));
        -webkit-backdrop-filter: blur(14px);
        backdrop-filter: blur(14px);
        color: var(--bk-ink, #f4f6fb);
        transform: rotateX(var(--tx, 0deg)) rotateY(var(--ty, 0deg)) translateZ(0);
        transform-style: preserve-3d;
        transition: transform 400ms var(--bk-e-out, cubic-bezier(.16,1,.3,1)), box-shadow 400ms ease;
    }
    .hv-card:hover { box-shadow: var(--bk-sh-2, inset 0 1px 0 rgba(255,255,255,.14), 0 40px 90px -30px rgba(0,0,0,.95)), 0 0 80px -30px rgba(247,178,59,.5); }

    .hv-chrome { background: rgba(255,255,255,.05); border-bottom: 1px solid var(--bk-line, rgba(255,255,255,.10)); }
    .hv-chrome-url { color: var(--bk-ink-3, #6d7a93); }
    .hv-live { color: var(--bk-green, #34d399); }
    .hv-dim { color: var(--bk-ink-2, #a8b3c7); }
    .hv-bright { color: var(--bk-ink, #f4f6fb); }
    .hv-accent { color: var(--bk-accent, #f7b23b); }
    .hv-good { color: var(--bk-green, #34d399); }

    /* --- tab channel --- */
    .hv-tabs {
        display: flex; gap: 3px; padding: 3px;
        background: rgba(255,255,255,.05);
        border: 1px solid var(--bk-line, rgba(255,255,255,.10));
        border-radius: var(--bk-r-pill, 999px);
    }
    .hv-tab {
        flex: 1; min-height: 34px; border-radius: var(--bk-r-pill, 999px);
        font-size: 11px; font-weight: 700; letter-spacing: .01em;
        color: var(--bk-ink-2, #a8b3c7);
        background: transparent; border: 0; cursor: pointer;
        transition: background-color var(--bk-dur-1, 240ms) var(--bk-e-out), color var(--bk-dur-1, 240ms) var(--bk-e-out);
    }
    .hv-tab:hover { color: var(--bk-ink, #f4f6fb); background: rgba(255,255,255,.06); }
    .hv-tab.is-active {
        background: var(--bk-accent, #f7b23b);
        color: var(--bk-accent-ink, #14100a);
        box-shadow: 0 6px 18px -6px rgba(247,178,59,.6);
    }
    .hv-tab:focus-visible { outline: 2px solid var(--bk-accent, #f7b23b); outline-offset: 2px; }

    /* --- blok ROAS (gelap dalam + glow amber) --- */
    .roas-block {
        background: linear-gradient(135deg, #060b17 0%, #131f38 100%);
        border: 1px solid rgba(247,178,59,.22);
        color: #fff;
        animation: roas-glow 4s ease-in-out infinite;
    }
    .hv-orb-1 { background: rgba(247,178,59,.22); filter: blur(20px); }
    .hv-orb-2 { background: rgba(56,189,248,.16); filter: blur(18px); }
    .roas-num { color: var(--bk-accent, #f7b23b); animation: count-fade 1.8s ease; }

    /* --- metric & panel --- */
    .metric-card, .metric-panel {
        background: rgba(255,255,255,.045);
        border: 1px solid var(--bk-line, rgba(255,255,255,.10));
    }
    .metric-card { transition: transform var(--bk-dur-1, 240ms) var(--bk-e-out), background var(--bk-dur-1, 240ms) ease; }
    .metric-card:hover { transform: translateY(-3px); background: rgba(247,178,59,.10); }
    .metric-panel { transition: border-color var(--bk-dur-2, 520ms) ease; }
    .metric-panel:hover { border-color: rgba(247,178,59,.3); }

    .hv-chip-blue   { background: rgba(56,189,248,.16);  color: #7dd3fc; }
    .hv-chip-purple { background: rgba(167,139,250,.16); color: #c4b5fd; }
    .hv-chip-green  { background: rgba(52,211,153,.16);  color: #6ee7b7; }
    .hv-chip-amber  { background: rgba(247,178,59,.16);  color: #fcd34d; }
    .hv-badge { background: rgba(52,211,153,.14); color: #6ee7b7; }

    .bar { background: linear-gradient(to top, rgba(247,178,59,.45), var(--bk-accent, #f7b23b)); }

    /* --- ticker order live --- */
    .hv-ticker {
        background: rgba(10,17,34,.86);
        border: 1px solid var(--bk-line, rgba(255,255,255,.12));
        box-shadow: var(--bk-sh-1, 0 18px 40px -24px rgba(0,0,0,.8));
        -webkit-backdrop-filter: blur(10px);
        backdrop-filter: blur(10px);
        border-radius: var(--bk-r-md, 18px);
        max-height: 92px;
    }
    .hv-ticker-track { display: flex; flex-direction: column; animation: hv-ticker 12s linear infinite; }
    .hv-ticker:hover .hv-ticker-track { animation-play-state: paused; }
    .hv-ticker-row { min-height: 40px; padding: 5px 4px; }
    @keyframes hv-ticker { from { transform: translateY(0); } to { transform: translateY(-50%); } }
    .hv-t-green { background: rgba(52,211,153,.16); color: #6ee7b7; }
    .hv-t-amber { background: rgba(247,178,59,.16); color: #fcd34d; }
    .hv-t-sky   { background: rgba(56,189,248,.16); color: #7dd3fc; }

    /* --- floating notif --- */
    .hv-float {
        background: rgba(10,17,34,.86);
        border: 1px solid var(--bk-line, rgba(255,255,255,.12));
        box-shadow: var(--bk-sh-1, 0 18px 40px -24px rgba(0,0,0,.8));
        -webkit-backdrop-filter: blur(10px);
        backdrop-filter: blur(10px);
        border-radius: var(--bk-r-md, 18px);
    }

    /* --- penanda mock: letaknya di luar kartu (di atas bg hero) → ink-2, bukan ink-3 --- */
    .hv-mock {
        position: absolute; top: -26px; right: 4px;
        font-family: ui-monospace, monospace; font-size: 9px; letter-spacing: .12em; text-transform: uppercase;
        color: var(--bk-ink-2, #a8b3c7);
    }

    /* ============ keyframes (warisan hero lama, dipertahankan) ============ */
    @keyframes roas-glow {
        0%, 100% { box-shadow: 0 0 30px rgba(247, 178, 59, 0.10); }
        50%      { box-shadow: 0 0 54px rgba(247, 178, 59, 0.22); }
    }
    @keyframes count-fade { from { opacity: 0; transform: scale(.9); } to { opacity: 1; transform: scale(1); } }
    .bar-anim { transform-origin: bottom; animation: bar-grow .8s var(--bk-e-spring, cubic-bezier(.34,1.56,.64,1)) forwards; }
    @keyframes bar-grow { from { transform: scaleY(0); opacity: .4; } to { transform: scaleY(1); } }
    .live-dot { background: var(--bk-green, #34d399); }
    .live-dot::after {
        content: ""; position: absolute; inset: -2px; border-radius: 9999px;
        background: rgba(52, 211, 153, 0.4);
        animation: live-ping 1.8s ease-in-out infinite;
    }
    @keyframes live-ping { 0%, 100% { opacity: 0; transform: scale(1); } 50% { opacity: .6; transform: scale(2); } }
    .badge-pop { animation: badge-pop .6s var(--bk-e-spring, cubic-bezier(.34,1.56,.64,1)) 1.2s both; }
    @keyframes badge-pop { from { transform: scale(0); opacity: 0; } to { transform: scale(1); opacity: 1; } }
    .trend-line { stroke-dasharray: 200; stroke-dashoffset: 200; animation: draw-trend 2s var(--bk-e-out, cubic-bezier(.22,1,.36,1)) .6s forwards; }
    @keyframes draw-trend { to { stroke-dashoffset: 0; } }
    .hv-float { animation: floatNotif 5s ease-in-out infinite; }
    @keyframes floatNotif { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-8px); } }

    /* Titik akhir grafik — dulu SMIL <animate>, kini CSS supaya bisa di-gate */
    .hv-pulse { transform-box: fill-box; transform-origin: center; animation: hv-dot 2s ease-in-out infinite; }
    .hv-pulse-ring { transform-box: fill-box; transform-origin: center; animation: hv-dot-ring 2s ease-in-out infinite; }
    @keyframes hv-dot { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.6); } }
    @keyframes hv-dot-ring { 0%, 100% { transform: scale(1); opacity: .3; } 50% { transform: scale(1.8); opacity: 0; } }

    /* ============ GATE aksesibilitas — dulu tidak ada di komponen ini ============ */
    @media (prefers-reduced-motion: reduce) {
        .hv-aura, .roas-block, .live-dot::after, .hv-pulse, .hv-pulse-ring,
        .hv-float, .hv-ticker-track { animation: none; }
        .hv-card { transform: none; transition: box-shadow 200ms ease; }
        .bar-anim, .badge-pop, .trend-line, .roas-num { animation: none; }
        .bar-anim { transform: none; opacity: 1; }
        .trend-line { stroke-dashoffset: 0; }
        .badge-pop, .roas-num { opacity: 1; transform: none; }
        .metric-card:hover, .hv-tab { transition: none; }
    }
</style>
