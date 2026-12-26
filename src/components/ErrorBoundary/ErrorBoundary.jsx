import { Component } from 'react';

// Without this, one bad render anywhere blanks the whole app — mid-workout,
// with no way back short of force-quitting it.
export default class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    console.error('Screen crashed:', error, info?.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ padding: '80px 24px', textAlign: 'center' }}>
        <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Something went wrong</div>
        <p style={{ color: 'var(--text-secondary)', marginBottom: 20 }}>
          Your workouts are safe. If you were mid-workout, reopen it from the Today screen.
        </p>
        <button
          style={{ background: 'var(--brand)', color: '#fff', fontWeight: 600, padding: '12px 24px', borderRadius: 'var(--radius-lg)' }}
          onClick={() => { window.location.href = '/'; }}
        >
          Reload the app
        </button>
      </div>
    );
  }
}
