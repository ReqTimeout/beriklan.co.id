<script>
    import { onMount } from 'svelte';
    import { Target, MessageCircle, TrendingUp, Users, Sparkles, Heart, Video, Search, BarChart3, CheckCircle2 } from 'lucide-svelte';

    /* =========================================================================
       OMNICHANNEL MAP · Midnight Studio (Fase 2.2)
       - Angka leads & pulse menghormati prefers-reduced-motion (dulu jalan terus)
       - Kanal bisa diklik: garis + ring di-pin, hub tengah menyebut kanal terpilih
       - Kartu miring halus mengikuti pointer (mouse only)
       - Kartu melayang pakai token --bk-* (ikut subtree data-theme="midnight")
       Angka di bawah = CONTOH VISUAL (mock), bukan klaim hasil klien.
       ========================================================================= */

    let mounted = false;
    let reduced = false;
    let pulseIndex = 0;
    let pinned = -1;
    let leadCount = 0;
    let tiltX = 0;
    let tiltY = 0;
    let rootEl;
    let channels = [
        { id: 1, Icon: Target, label: 'Meta Ads', color: '#1877f2', x: 15, y: 30, leads: 142 },
        { id: 2, Icon: Video, label: 'TikTok Ads', color: '#000', x: 75, y: 30, leads: 98 },
        { id: 3, Icon: Search, label: 'Google Ads', color: '#ea4335', x: 15, y: 65, leads: 124 },
        { id: 4, Icon: Video, label: 'YouTube Ads', color: '#ff0000', x: 75, y: 65, leads: 67 },
    ];

    const TOTAL_LEADS = 431;

    function selectChannel(i) {
        pinned = pinned === i ? -1 : i;
    }

    function onPointerMove(e) {
        if (reduced || !rootEl) return;
        const r = rootEl.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width - 0.5;
        const py = (e.clientY - r.top) / r.height - 0.5;
        tiltY = +(px * 6).toFixed(2);
        tiltX = +(-py * 4).toFixed(2);
    }
    function onPointerLeave() { tiltX = 0; tiltY = 0; }

    onMount(() => {
        mounted = true;
        reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        // Tilt hanya untuk pointer presisi (mouse), bukan layar sentuh.
        // Dipasang lewat addEventListener, bukan atribut on:, supaya Svelte
        // tidak menuntut keyboard handler pada elemen non-interaktif.
        const fine = window.matchMedia('(pointer: fine)').matches;
        if (rootEl && fine) {
            rootEl.addEventListener('pointermove', onPointerMove);
            rootEl.addEventListener('pointerleave', onPointerLeave);
        }

        if (reduced) {
            leadCount = TOTAL_LEADS;
            return;
        }

        const start = performance.now();
        function tick(now) {
            const t = Math.min((now - start) / 2000, 1);
            const ease = 1 - Math.pow(1 - t, 3);
            leadCount = Math.round(TOTAL_LEADS * ease);
            if (t < 1) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);

        const pulse = setInterval(() => {
            if (pinned >= 0) return;                      // user pegang kendali
            pulseIndex = (pulseIndex + 1) % channels.length;
        }, 1800);
        return () => clearInterval(pulse);
    });

    function totalLeads() {
        return channels.reduce((sum, c) => sum + c.leads, 0);
    }
</script>

<div
    bind:this={rootEl}
    class="relative w-full max-w-lg mx-auto aspect-square {mounted ? 'is-mounted' : ''}"
>
    <!-- Glow backdrop -->
    <div class="absolute -inset-10 pointer-events-none" aria-hidden="true">
        <div class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[480px] h-[480px] bg-gradient-to-br from-accent/15 via-teal/12 to-purple-500/10 rounded-full" style="filter: blur(48px);"></div>
    </div>

    <!-- Card — bungkus tilt supaya tidak berkelahi dengan animasi cardIn -->
    <div class="om-tilt relative w-full h-full" style="--om-tx: {tiltX}deg; --om-ty: {tiltY}deg;">
    <div class="hv-card relative w-full h-full bg-white rounded-2xl shadow-pop border border-gray-100 overflow-hidden">
        <div class="flex items-center gap-1.5 px-4 py-2.5 bg-soft border-b border-gray-100">
            <span class="w-2.5 h-2.5 rounded-full bg-red-400"></span>
            <span class="w-2.5 h-2.5 rounded-full bg-yellow-400"></span>
            <span class="w-2.5 h-2.5 rounded-full bg-green-400"></span>
            <span class="ml-3 text-[10px] font-mono text-muted flex items-center gap-1.5">
                <BarChart3 class="w-3 h-3" />
                Omnichannel Report · November 2026
            </span>
        </div>

        <!-- Map area -->
        <div class="relative w-full h-[calc(100%-40px)] p-4">
            <!-- Connection lines -->
            <svg class="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
                <!-- Lines from each channel to center -->
                {#each channels as ch, i}
                    <line x1={ch.x} y1={ch.y} x2="50" y2="50"
                        stroke={ch.color}
                        stroke-width={pinned === i ? 1.6 : 0.8}
                        stroke-dasharray="3 2"
                        opacity={pinned === i ? 0.85 : pinned >= 0 ? 0.12 : 0.3}
                        class="conn-line"
                        style="animation: dashFlow 2s linear infinite {i * 0.3}s;"
                    />
                {/each}
            </svg>

            <!-- Center hub -->
            <div class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20">
                <div class="relative">
                    <div class="om-hub w-20 h-20 rounded-full bg-gradient-to-br from-ink via-primary-2 to-ink flex flex-col items-center justify-center shadow-pop">
                        <Sparkles class="w-5 h-5 text-accent" />
                        <p class="text-[8px] font-bold text-white uppercase tracking-wider mt-0.5 leading-tight text-center px-1">
                            {pinned >= 0 ? channels[pinned].label : 'Beriklan'}
                        </p>
                    </div>
                    <!-- Pulse rings -->
                    <span class="absolute inset-0 rounded-full border-2 border-accent/40 pulse-ring"></span>
                    <span class="absolute inset-0 rounded-full border-2 border-accent/30 pulse-ring" style="animation-delay: 1s;"></span>
                </div>
            </div>

            <!-- Channel nodes — bisa disentuh: garis + ring di-pin, hub menyebut kanal -->
            {#each channels as ch, i}
                <div class="absolute z-10 channel-node" style="left: {ch.x}%; top: {ch.y}%; transform: translate(-50%, -50%);">
                    <div class="relative">
                        <button
                            type="button"
                            class="om-node w-14 h-14 rounded-2xl flex items-center justify-center border-2 border-white"
                            style="background: {ch.color};"
                            aria-pressed={pinned === i}
                            title="Sorot kanal {ch.label}"
                            on:click={() => selectChannel(i)}
                        >
                            <svelte:component this={ch.Icon} size="20" strokeWidth="2.5" color="white" />
                        </button>
                        {#if pulseIndex === i || pinned === i}
                            <span class="absolute inset-0 rounded-2xl border-2 pulse-ring-node" style="border-color: {ch.color};"></span>
                        {/if}
                        <div class="absolute top-full left-1/2 -translate-x-1/2 mt-1.5 px-2 py-0.5 bg-white rounded shadow-md whitespace-nowrap">
                            <p class="text-[9px] font-bold text-ink leading-tight">{ch.label}</p>
                            <p class="text-[8px] text-muted leading-tight">{ch.leads} leads</p>
                        </div>
                    </div>
                </div>
            {/each}
        </div>
    </div>
    </div><!-- /om-tilt -->

    <!-- FLOATING: Total leads -->
    <div class="hv-float-1 om-float absolute -left-2 md:-left-12 top-12 rounded-xl p-3 w-48 hidden md:block">
        <div class="flex items-center gap-2">
            <div class="om-ic-accent w-8 h-8 rounded-full flex items-center justify-center">
                <Users class="w-4 h-4" />
            </div>
            <div>
                <p class="om-fk text-[9px] uppercase tracking-wider font-bold">Total Leads</p>
                <p class="om-fv text-base font-display font-extrabold leading-tight">{leadCount}<span class="om-fx text-[9px] font-bold ml-0.5">/bulan</span></p>
            </div>
        </div>
    </div>

    <!-- FLOATING: ROAS -->
    <div class="hv-float-2 om-float absolute -right-2 md:-right-12 top-4 rounded-xl p-3 w-44 hidden md:block">
        <p class="om-fk text-[9px] uppercase tracking-wider font-bold">Rata-rata ROAS</p>
        <p class="om-fv text-2xl font-display font-extrabold mt-1">4.6<span class="om-fx text-sm">x</span></p>
        <div class="om-track mt-2 h-1.5 rounded-full overflow-hidden">
            <div class="h-full bg-gradient-to-r from-accent via-accent-2 to-orange-500 rounded-full" style="width: 92%;"></div>
        </div>
    </div>

    <!-- FLOATING: Synergy -->
    <div class="hv-float-3 om-float absolute -right-2 md:-right-10 bottom-4 rounded-xl p-3 w-52 hidden lg:flex items-center gap-2">
        <div class="om-ic-teal w-9 h-9 rounded-full flex items-center justify-center shrink-0">
            <CheckCircle2 class="w-4 h-4 text-white" />
        </div>
        <div class="min-w-0">
            <p class="om-fk text-[9px] uppercase tracking-wider font-bold">Sinergi</p>
            <p class="om-fv text-base font-display font-extrabold leading-tight">Semua kanal</p>
        </div>
        <span class="live-dot relative w-1.5 h-1.5 rounded-full bg-green ml-auto anim-pulse"></span>
    </div>

    <!-- Label jujur: angka di dalam mock = contoh visual, bukan data live (AGENTS.md §4.2) -->
    <span class="bk-claim-mock">Visual demo · bukan data live</span>
</div>

<style>
    /* ====== PERMUKAAN — kartu report tetap terang ("screenshot" di atas hero
       Midnight; warna kanal #000 TikTok tidak akan kelihatan di atas kaca
       gelap), sedangkan kartu melayang di luar kartu baca token --bk-*
       seperti mock jasa lain. ====== */
    .om-tilt {
        transform: perspective(900px) rotateX(var(--om-tx, 0deg)) rotateY(var(--om-ty, 0deg));
        transform-style: preserve-3d;
        transition: transform 320ms var(--bk-e-out, cubic-bezier(0.16, 1, 0.3, 1));
    }
    .om-float {
        background: var(--bk-glass, #ffffff);
        border: 1px solid var(--bk-line, #f3f4f6);
        box-shadow: var(--bk-sh-2, 0 12px 32px rgba(15, 30, 61, 0.10), 0 4px 8px rgba(15, 30, 61, 0.06));
        -webkit-backdrop-filter: blur(14px) saturate(140%);
        backdrop-filter: blur(14px) saturate(140%);
        color: var(--bk-ink, #0f1e3d);
    }
    .om-fk, .om-fx { color: var(--bk-ink-2, #6b7280); }
    .om-fv { color: var(--bk-ink, #0f1e3d); }
    .om-track { background: var(--bk-surface-2, #f7f8fb); }

    /* Hub tengah: rim halus + cahaya amber (satu-satunya "lampu" Midnight) */
    .om-hub {
        box-shadow: 0 0 0 1px var(--bk-line-strong, rgba(15, 30, 61, 0.16)),
                    0 0 34px -10px rgba(247, 178, 59, 0.55);
    }

    /* Kanal bisa diklik — kasih affordance + focus ring yang terlihat */
    .om-node {
        cursor: pointer;
        box-shadow: 0 10px 24px -12px rgba(0, 0, 0, 0.55);
        transition: transform var(--bk-dur-1, 200ms) var(--bk-e-out, ease);
    }
    .om-node:hover { transform: scale(1.08); }
    .om-node:focus-visible { outline: 2px solid var(--bk-accent, #f59e0b); outline-offset: 3px; }

    .om-ic-accent { background: var(--bk-accent-soft, rgba(245, 158, 11, 0.15)); color: var(--bk-accent, #f59e0b); }
    .om-ic-teal { background: linear-gradient(135deg, var(--bk-teal, #0ea5e9), #3b82f6); }

    .hv-card { opacity: 0; transform: scale(0.95); }
    .is-mounted .hv-card { animation: cardIn 0.7s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
    @keyframes cardIn { to { opacity: 1; transform: scale(1); } }

    .pulse-ring {
        animation: pulseOut 2s ease-out infinite;
    }
    @keyframes pulseOut {
        0% { transform: scale(1); opacity: 0.6; }
        100% { transform: scale(1.6); opacity: 0; }
    }

    .pulse-ring-node {
        animation: pulseNodeOut 1.5s ease-out infinite;
    }
    @keyframes pulseNodeOut {
        0% { transform: scale(1); opacity: 0.8; }
        100% { transform: scale(1.5); opacity: 0; }
    }

    .live-dot::after {
        content: ''; position: absolute; inset: 0; border-radius: 9999px;
        background: currentColor;
        animation: ping 1.5s ease-out infinite;
    }
    @keyframes ping {
        0% { transform: scale(1); opacity: 0.7; }
        80%, 100% { transform: scale(2.4); opacity: 0; }
    }

    .anim-pulse { animation: pulse 2s ease-in-out infinite; }
    @keyframes pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.6; transform: scale(1.15); }
    }

    @keyframes dashFlow {
        from { stroke-dashoffset: 0; }
        to { stroke-dashoffset: -10; }
    }

    .hv-float-1 { animation: floatNotif 6s ease-in-out infinite 0.3s; }
    .hv-float-2 { animation: floatNotif 6s ease-in-out infinite 1.3s; }
    .hv-float-3 { animation: floatNotif 6s ease-in-out infinite 2.1s; }
    @keyframes floatNotif {
        0%, 100% { transform: translateY(0); }
        50% { transform: translateY(-8px); }
    }

    @media (prefers-reduced-motion: reduce) {
        .hv-card, .is-mounted .hv-card { animation: none; opacity: 1; transform: none; }
        .pulse-ring, .pulse-ring-node, .hv-float-1, .hv-float-2, .hv-float-3, .anim-pulse, .live-dot::after { animation: none; }
        /* garis putus-putus di-set lewat inline style → perlu important di gate */
        .conn-line { animation: none !important; }
        .om-tilt { transform: none; transition: none; }
        .om-node, .om-node:hover { transition: none; transform: none; }
    }
</style>
