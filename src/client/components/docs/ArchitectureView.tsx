export function ArchitectureView() {
  return (
    <div className="mx-auto max-w-[920px] px-5 py-12 sm:px-8 space-y-10 text-[#22221F]">
      <div className="border-b border-[#22221F]/15 pb-6 space-y-3">
        <div className="text-xs font-medium text-[#B86B49]">Architecture &amp; Compliance Notes</div>
        <h1 className="font-editorial text-4xl sm:text-5xl">
          Architecture, Regulatory Boundaries &amp; Safety Governance
        </h1>
        <p className="text-sm text-[#45443F] leading-relaxed">
          Transparent engineering documentation of how Nítòsí supports Osogbo neighbourhood commerce,
          approved online pharmaceutical ordering, and food delivery inside a modular monolith.
        </p>
      </div>

      <section className="space-y-4">
        <h2 className="font-editorial text-3xl">1. Persistence &amp; Modular Service Layer</h2>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-3 text-xs leading-relaxed text-[#45443F]">
          <p>
            <strong className="text-[#22221F]">Transactional Storage:</strong> Nítòsí runs a modular Express monolith
            backed by Node 22’s native <code className="font-mono">node:sqlite</code> engine with WAL journaling,
            UUID primary keys, strict foreign keys, versioned SQL migrations, and FTS5 + trigram fuzzy matching.
          </p>
          <p>
            <strong className="text-[#22221F]">Domain Purity:</strong> All state transitions and pricing totals live
            in shared TypeScript modules (<code className="font-mono">src/shared/stateMachines.ts</code>) enforced
            server-side inside atomic transactions.
          </p>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-editorial text-3xl">2. PCN Regulatory Safety &amp; Pharmaceutical Ordering</h2>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-3 text-xs leading-relaxed text-[#45443F]">
          <p>
            <strong className="text-[#22221F]">Admin-Governed Product Classification:</strong> Pharmacies cannot
            self-classify medicines to unlock online checkout. Only Nítòsí Operations can classify items as{' '}
            <code className="font-mono">ELIGIBLE_ORDINARY</code>,{' '}
            <code className="font-mono">REQUIRES_PHARMACIST_REVIEW</code>, or{' '}
            <code className="font-mono">REQUIRES_PRESCRIPTION</code>. Controlled or prohibited substances (
            <code className="font-mono">PROHIBITED_CONTROLLED</code>) and unapproved items are blocked with HTTP 403.
          </p>
          <p>
            <strong className="text-[#22221F]">Central Feature Gate &amp; Webhook Integrity:</strong> Online
            pharmaceutical checkout is gated behind <code className="font-mono">pharmacy_online_checkout_enabled</code>
            and idempotent signed payment webhook verification.
          </p>
        </div>
      </section>
    </div>
  );
}
