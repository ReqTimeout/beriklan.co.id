// Helper WhatsApp CTA — konvensi AGENTS §4.5 + template fee-model (plan §1.7).
// Nomor JANGAN diganti, beacon tracking JANGAN dihapus (di Layout.astro).
export const WA_BASE = 'https://wa.me/62811919328';

/**
 * Link audit gratis fee-model:
 * "Halo Beriklan, saya ingin audit gratis untuk {service} (fee Rp {fee}/bln, di luar budget iklan). Mohon info."
 */
export function waAuditLink(service, feeLabel) {
  const msg = `Halo Beriklan, saya ingin audit gratis untuk ${service} (fee Rp ${feeLabel}/bln, di luar budget iklan). Mohon info.`;
  return `${WA_BASE}?text=${encodeURIComponent(msg)}`;
}

/** Link bundel: "Halo Beriklan, saya ingin audit gratis untuk {bundle} (bulan pertama Rp X, lalu Rp Y/bln, di luar budget iklan). Mohon info." */
export function waBundleLink(bundleName, firstLabel, monthlyLabel) {
  const msg = `Halo Beriklan, saya ingin audit gratis untuk ${bundleName} (bulan pertama Rp ${firstLabel}, lalu Rp ${monthlyLabel}/bln, di luar budget iklan). Mohon info.`;
  return `${WA_BASE}?text=${encodeURIComponent(msg)}`;
}
