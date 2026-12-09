/** Shown when the app crashes. Plain inline styles: it must work even if the app's CSS failed. */
export function ErrorScreen({ eventId }: { eventId?: string | undefined }) {
  return (
    <main
      role="alert"
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
        background: '#F8FAFC',
        color: '#0B1F3A',
        fontFamily: "'Plus Jakarta Sans', Arial, Helvetica, sans-serif",
      }}
    >
      <div
        style={{
          maxWidth: 420,
          textAlign: 'center',
          background: '#FFFFFF',
          border: '1px solid #E2E8F0',
          borderRadius: 12,
          padding: 32,
        }}
      >
        <img src="/favicon.svg" alt="Adspherio" width={48} height={48} />
        <h1 style={{ fontSize: 22, margin: '16px 0 8px' }}>Something went wrong</h1>
        <p style={{ color: '#64748B', margin: '0 0 20px', lineHeight: 1.5 }}>
          Please reload the page. If this keeps happening, contact support.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            background: '#2563EB',
            color: '#FFFFFF',
            border: 0,
            borderRadius: 8,
            padding: '10px 20px',
            fontSize: 15,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Reload
        </button>
        {eventId ? (
          <p style={{ color: '#64748B', fontSize: 12, marginTop: 16 }}>Error ID: {eventId}</p>
        ) : null}
      </div>
    </main>
  );
}
