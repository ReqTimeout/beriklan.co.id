<script>
    import { slide } from 'svelte/transition';
    import { quintOut } from 'svelte/easing';

    // Fee-model (Fase 2.1) — selaras dengan schema FAQPage di index.astro.
    // Komponen ini HANYA dipakai homepage. Halaman jasa pakai FaqAccordion.
    const faqs = [
        {
            q: 'Apakah fee sudah termasuk budget iklan?',
            a: 'BELUM. Fee = biaya jasa pengelolaan. Budget iklan Anda bayar langsung ke platform di akun milik Anda sendiri — tanpa markup, tanpa biaya tersembunyi.'
        },
        {
            q: 'Berapa fee pengelolaan di Beriklan?',
            a: 'Mulai Rp 2.500.000 per bulan (floor retainer ads). Meta Ads Rp 3.500.000, Google Ads Rp 2.500.000–5.000.000, TikTok/YouTube Rp 2.500.000–4.000.000, Combo Meta+Google Rp 6.000.000. Budget iklan selalu terpisah.'
        },
        {
            q: 'Kenapa fee-nya flat, bukan persen dari budget?',
            a: 'Agency lazim memungut 10–20% dari budget iklan — makin besar spend, makin besar fee mereka. Kami flat: fee naik hanya kalau scope kerja bertambah, bukan kalau dompet Anda terbuka.'
        },
        {
            q: 'Berapa lama dari brief sampai iklan tayang?',
            a: 'Rata-rata 7–14 hari: Hari 1 dengar (brief 30 menit), Hari 2–4 diagnosa (audit + Brief Strategi), Hari 5–10 bangun (kreatif/copy/LP/tracking), Hari 11+ jalan dan rawat. Maksimal 30 hari.'
        },
        {
            q: 'Apa bedanya dengan agency lain?',
            a: 'Tiga hal: (1) Anda pegang akun Meta/Google/TikTok — kami hanya yang manage; (2) laporan tiap Senin dalam bahasa manusia, bukan jargon; (3) tidak ada lock 6-12 bulan — bulanan saja, berhenti kapan saja.'
        },
        {
            q: 'Perlu siapkan apa saja?',
            a: 'Cukup business profile singkat Anda + akses ke akun iklan (kalau sudah ada). Kalau belum ada, kami setup dari nol — Meta Pixel, Google Tag, TikTok Pixel, semuanya diurus.'
        },
        {
            q: 'Bagaimana jika hasil tidak sesuai target?',
            a: 'Kami melakukan evaluasi terbuka pada bulan kedua dan ketiga. Apabila pendekatan kami terbukti tidak sesuai dengan karakter bisnis Anda, kami akan merekomendasikan pergantian strategi. Kasus ini jarang terjadi — namun kami transparan mengenai kemungkinan tersebut sejak awal.'
        },
        {
            q: 'Kenapa tidak kasih guaranteed ROAS?',
            a: 'Karena ROAS tergantung banyak faktor di luar kuasa kami (produk, harga, funnel, landing page). Tidak ada agency jujur yang bisa janji ranking 1 dalam 30 hari. Yang kami jamin: effort maksimal + optimasi berdasarkan data + laporan yang jujur.'
        },
    ];

    let openIdx = -1;
    function toggle(i) {
        openIdx = openIdx === i ? -1 : i;
    }
</script>

<div class="reveal-stagger max-w-3xl mx-auto space-y-3">
    {#each faqs as item, i}
        <div class="faq-item bg-white border border-gray-100 rounded-xl overflow-hidden shadow-soft transition-all duration-300 hover:shadow-pop hover:border-accent/30">
            <button
                type="button"
                on:click={() => toggle(i)}
                class="w-full text-left px-6 py-5 flex items-center justify-between gap-4 group"
                aria-expanded={openIdx === i}
            >
                <span class="font-display font-bold text-base md:text-lg text-ink group-hover:text-accent transition-colors leading-snug">
                    {item.q}
                </span>
                <span class="faq-toggle shrink-0 w-8 h-8 rounded-full bg-soft flex items-center justify-center group-hover:bg-accent group-hover:text-ink transition-all">
                    <svg class="w-4 h-4 transition-transform duration-300" class:rotate-45={openIdx === i} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4"/>
                    </svg>
                </span>
            </button>
            {#if openIdx === i}
                <div transition:slide={{ duration: 250, easing: quintOut }}>
                    <div class="px-6 pb-5 pt-0 text-muted leading-relaxed text-sm md:text-base border-t border-gray-50">
                        <p class="pt-4">{item.a}</p>
                    </div>
                </div>
            {/if}
        </div>
    {/each}
</div>

<style>
    .faq-item-enter {
        opacity: 0;
        transform: translateY(14px);
        animation: faqIn 0.5s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    @keyframes faqIn {
        to { opacity: 1; transform: translateY(0); }
    }
    @media (prefers-reduced-motion: reduce) {
        .faq-item-enter { animation: none; opacity: 1; transform: none; }
    }
</style>
